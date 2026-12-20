/* Inventur – einfache Offline-Erfassung. Kein Server: alle Daten liegen in IndexedDB auf dem Gerät. */
(function () {
  'use strict';

  // Die Versionsnummer steht nur in index.html: <meta name="inventur-version" content="…">
  var VERSION = (function () {
    var m = document.querySelector('meta[name="inventur-version"]');
    return (m && m.getAttribute('content')) || '?';
  })();
  var DB_NAME = 'inventur';
  // 1 = bis v7 (eintraege, fotos, einstellungen); 2 = ab v8: Store „artikel“ (Artikelliste), Einträge mit Einheiten
  var DB_VERSION = 2;
  var STANDARD_HERSTELLER = ['Schüco', 'Dormakaba', 'GEZE', 'Record', 'Sonstige'];
  var FOTO_MAX_KANTE = 1600;
  var FOTO_QUALITAET = 0.8;
  var VORSCHAU_KANTE = 160;
  var GANZ_STELLEN = 6;    // Stellen vor dem Komma
  var KOMMA_STELLEN = 3;   // Stellen nach dem Komma (nur Maßeinheiten)
  var EINHEITEN_WAHL = ['Stück', 'Pack', 'VE', 'm', 'Stab', 'Rolle', 'Set', 'PAA'];
  /* Einheiten für „+ lose“ bei Pack mit bekannter Stückzahl (Artikelliste: loseeinheit/loseinhalt) */
  var LOSE_EINHEITEN = ['Stück', 'PAA'];
  var DEZIMAL_EINHEITEN = ['m', 'm²', 'lfdm', 'km'];
  var LISTE_FORMAT = 'inventur-artikelliste';
  var LISTE_MAX_BYTES = 30 * 1024 * 1024;
  var LISTE_MAX_ARTIKEL = 100000;
  var VORSCHLAG_MIN = 3;
  var VORSCHLAG_MAX = 6;

  var $ = function (id) { return document.getElementById(id); };

  /* ---------- Plattform: Browser oder Android-App ----------
     In der Android-App (Ordner android/) stellt die Hülle das Objekt window.InventurAndroid bereit.
     Im Browser fehlt es, dann läuft alles wie bisher. Alle Android-Weichen gehen über ANDROID. */
  var ANDROID = (function () {
    try {
      var b = window.InventurAndroid;
      return b && typeof b.exportBeginnen === 'function' ? b : null;
    } catch (e) { return null; }
  })();
  var nativRueck = {}, nativZaehler = 0;
  /* Asynchroner Aufruf in die Hülle: sie antwortet später über window.inventurNativ(id, ok, text). */
  function nativAufruf(methode, args) {
    return new Promise(function (ok, fehler) {
      var id = 'r' + (++nativZaehler);
      nativRueck[id] = function (erfolg, text) {
        delete nativRueck[id];
        if (erfolg) ok(text); else fehler(new Error(text || 'Fehler'));
      };
      try { ANDROID[methode].apply(ANDROID, args.concat([id])); } catch (e) { delete nativRueck[id]; fehler(e); }
    });
  }
  if (ANDROID) {
    window.inventurNativ = function (id, erfolg, text) {
      var f = nativRueck[id];
      if (f) f(!!erfolg, text == null ? '' : String(text));
    };
  }
  function plattformWachHalten(an) {
    if (!ANDROID) return;
    try { ANDROID.wachHalten(!!an); } catch (e) { /* egal */ }
  }

  /* ---------- Zustand ---------- */
  var db = null;
  var zustand = {
    geraet: '',
    hersteller: [],     // eigene Lieferanten (früher „Hersteller“), zusätzlich zu denen aus der Artikelliste
    aktiv: '',          // bevorzugter Lieferant ('' = automatisch)
    letzterExport: 0,
    eintraege: [],      // ohne Foto-Daten, nur Vorschaubild
    entwurfFoto: null,  // { buf, type, thumb }
    fotoLaeuft: false,  // Foto wird gerade verkleinert
    fotoLauf: 0,        // zählt hoch, wenn ein laufendes Foto nicht mehr gebraucht wird
    speichert: false,
    seite: 'erfassen',
    modus: 'scan',      // 'scan' = Kamera, 'hand' = eintippen
    schritt: 'nummer',  // 'nummer' -> 'stueck' -> speichern; 'foto' = ohne Nummer mit Foto
    nummer: '',
    artikel: null,      // gewählter Artikel (Kopie aus der Liste oder unbekannt/Foto)
    gezaehlt: '',       // Eingabe als Text, z. B. "4" oder "2,5"
    lose: '',
    feld: 'gezaehlt',   // welches Feld der Ziffernblock füllt
    sucht: false,       // Nachschlagen/Auswahl läuft (Dialog offen)
    scanWert: ''        // roh gelesener Code (für die Scan-Sperre, auch wenn die Nummer korrigiert wurde)
  };

  /* ---------- kleine Helfer ---------- */
  function el(tag, attrs) {
    var e = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        var v = attrs[k];
        if (v == null || v === false) return;
        if (k === 'class') e.className = v;
        else if (k === 'text') e.textContent = v;
        else if (k.slice(0, 2) === 'on') e.addEventListener(k.slice(2), v);
        else e.setAttribute(k, v === true ? '' : v);
      });
    }
    for (var i = 2; i < arguments.length; i++) {
      var c = arguments[i];
      if (c == null) continue;
      e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    }
    return e;
  }
  function leeren(node) { while (node.firstChild) node.removeChild(node.firstChild); }
  function zwei(n) { return (n < 10 ? '0' : '') + n; }
  function datumText(ts) { var d = new Date(ts); return zwei(d.getDate()) + '.' + zwei(d.getMonth() + 1) + '.' + d.getFullYear(); }
  function zeitText(ts, sek) { var d = new Date(ts); return zwei(d.getHours()) + ':' + zwei(d.getMinutes()) + (sek ? ':' + zwei(d.getSeconds()) : ''); }
  function datumIso(ts) { var d = new Date(ts); return d.getFullYear() + '-' + zwei(d.getMonth() + 1) + '-' + zwei(d.getDate()); }
  function warte(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function bereinigen(s) { return String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim(); }
  function kurz(s, max) { return bereinigen(s).replace(/\s+/g, ' ').slice(0, max); }
  function tausender(n) { return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '.'); }
  function vibrieren(ms) {
    if (ANDROID) { try { ANDROID.vibrieren(ms); } catch (e) { /* egal */ } return; }
    try {
      // vor dem ersten Antippen blockiert der Browser das Vibrieren ohnehin (und meldet einen Fehler in der Konsole)
      if (navigator.userActivation && !navigator.userActivation.hasBeenActive) return;
      if (navigator.vibrate) navigator.vibrate(ms);
    } catch (e) { /* egal */ }
  }

  /* ---------- Zahlen und Einheiten ---------- */
  function dezimalErlaubt(einheit) { return DEZIMAL_EINHEITEN.indexOf(einheit) >= 0; }
  function runden(x) { return Math.round(x * 1000) / 1000; }
  /* Zahl mit deutschem Komma, ohne Tausenderpunkte (auch für die CSV) */
  function zahlDe(x) {
    if (x == null || !isFinite(x)) return '';
    var s = String(runden(x));
    if (/e/i.test(s)) s = runden(x).toFixed(3).replace(/\.?0+$/, '');
    return s.replace('.', ',');
  }
  /* Eingabetext („2,5“, „2.5“, „4“) -> Zahl; NaN wenn ungültig. Leer = 0. */
  function zahlLesen(text, dezimal) {
    var t = String(text == null ? '' : text).trim().replace('.', ',');
    if (t === '') return 0;
    var muster = dezimal ? /^\d{1,6}(,\d{0,3})?$/ : /^\d{1,6}$/;
    if (!muster.test(t)) return NaN;
    return parseFloat(t.replace(',', '.'));
  }
  /* Anzeige-Name einer Einheit (gespeichert/exportiert wird immer der Originalname, z. B. „PAA“) */
  function anz(e) { return e === 'PAA' ? 'Paar' : String(e || ''); }
  function grossEinheit(e) { return anz(e).toUpperCase(); }

  /* ---------- Meldungen (Balken oben) ---------- */
  var meldungTimer = null;
  function meldungWeg() { clearTimeout(meldungTimer); $('meldung').classList.add('versteckt'); }
  function meldung(text, opts) {
    opts = opts || {};
    var m = $('meldung');
    leeren(m);
    m.appendChild(el('span', { class: 'meldung-text' },
      el('span', { class: 'meldung-haupt', text: text }),
      opts.zusatz ? el('small', { text: opts.zusatz }) : null));
    m.className = 'meldung' + (opts.fehler ? ' fehler' : '') + (opts.ok ? ' ok' : '');
    clearTimeout(meldungTimer);
    meldungTimer = setTimeout(meldungWeg, opts.dauer || (opts.fehler ? 5000 : 2500));
  }
  function fehlerMeldung(text) { meldung(text, { fehler: true }); }

  /* Bestätigung im Reiter „Erfassen“ (verdeckt keine Bedienelemente) */
  var erfolgTimer = null, erfolgRueckgaengig = null;
  function erfolgWeg() { clearTimeout(erfolgTimer); erfolgRueckgaengig = null; $('erfolg').classList.add('versteckt'); }
  function erfolg(teile, zusatz, rueckgaengigFn, neutral) {
    // teile: Textstücke, die jeweils nicht umbrochen werden („✓ 4711“, „· 12 Stück“)
    var haupt = $('erfolg-haupt');
    leeren(haupt);
    teile.forEach(function (t, i) {
      if (i) haupt.appendChild(document.createTextNode(' '));
      haupt.appendChild(el('span', { class: 'erfolg-teil', text: t }));
    });
    $('erfolg-zusatz').textContent = zusatz || '';
    erfolgRueckgaengig = rueckgaengigFn || null;
    var box = $('erfolg');
    box.className = 'erfolg' + (neutral ? ' neutral' : '');
    meldungWeg();
    clearTimeout(erfolgTimer);
    erfolgTimer = setTimeout(erfolgWeg, rueckgaengigFn ? 8000 : 3000);
  }

  /* ---------- Dialog ---------- */
  var dialogOffen = null;
  function dialog(opts) {
    return new Promise(function (fertig) {
      var hg = $('dialog-hintergrund');
      $('dialog-titel').textContent = opts.titel || '';
      var inhalt = $('dialog-inhalt');
      leeren(inhalt);
      (opts.inhalt || []).forEach(function (n) {
        inhalt.appendChild(typeof n === 'string' ? el('p', { text: n }) : n);
      });
      var kn = $('dialog-knoepfe');
      leeren(kn);
      function schliessen(wert) {
        if (dialogOffen !== zustandDialog) return;
        hg.classList.add('versteckt');
        leeren(inhalt);
        leeren(kn);
        dialogOffen = null;
        fertig(wert);
        kameraAbgleichen();
      }
      var zustandDialog = { schliessen: schliessen, schliessbar: opts.schliessbar !== false };
      dialogOffen = zustandDialog;
      scan.erkennen = false; // solange ein Dialog offen ist, nichts erkennen
      (opts.knoepfe || [{ text: 'OK', wert: true, klasse: 'knopf-haupt' }]).forEach(function (k) {
        kn.appendChild(el('button', {
          type: 'button',
          class: 'knopf ' + (k.klasse || 'knopf-neutral'),
          'data-wert': String(k.wert),
          text: k.text,
          onclick: function () {
            if (k.pruefen && !k.pruefen()) return;
            schliessen(k.wert);
          }
        }));
      });
      hg.classList.remove('versteckt');
      $('dialog').scrollTop = 0;
      hg.scrollTop = 0;
      var fokus = inhalt.querySelector('[data-fokus]');
      if (fokus) { try { fokus.focus(); if (fokus.select) fokus.select(); } catch (e) { /* egal */ } }
    });
  }
  /* Knopf im Dialog-Inhalt, der den Dialog mit einem Wert schließt */
  function dialogWahl(wert, attrs) {
    var kinder = Array.prototype.slice.call(arguments, 2);
    attrs = attrs || {};
    attrs.type = 'button';
    attrs.onclick = function () { if (dialogOffen) dialogOffen.schliessen(wert); };
    return el.apply(null, ['button', attrs].concat(kinder));
  }
  function frage(titel, text, jaText, jaKlasse, neinText) {
    return dialog({
      titel: titel,
      inhalt: Array.isArray(text) ? text : [text],
      knoepfe: [
        { text: jaText, wert: true, klasse: jaKlasse || 'knopf-haupt' },
        { text: neinText || 'Abbrechen', wert: false, klasse: 'knopf-neutral' }
      ]
    });
  }
  /* Enter in einem Dialog-Eingabefeld = erster Knopf */
  function enterKlicktErstenKnopf(feld) {
    feld.addEventListener('keydown', function (ev) {
      if (ev.key !== 'Enter') return;
      ev.preventDefault();
      var k = $('dialog-knoepfe').querySelector('button');
      if (k) k.click();
    });
  }

  /* ---------- Datenbank ---------- */
  /* Einträge bis v7 hatten nur hersteller + stueck. Ab v8: Lieferant, Zähleinheit, Menge usw. */
  function eintragMigrieren(v) {
    if (!v || typeof v !== 'object' || v.menge != null) return null;
    var stueck = typeof v.stueck === 'number' && isFinite(v.stueck) ? v.stueck : parseInt(v.stueck, 10) || 0;
    v.lieferant = v.hersteller || '';
    v.kurztext = '';
    v.gezaehlt = stueck;
    v.zaehleinheit = 'Stück';
    v.inhalt = 1;
    v.lose = null;
    v.menge = stueck;
    v.einheit = 'Stück';
    v.einheitSh = '';
    v.inListe = null; // unbekannt: damals gab es keine Artikelliste
    v.hinweis = 'erfasst vor v8 (ohne Artikelliste)';
    return v;
  }
  function dbOeffnen() {
    return new Promise(function (ok, fehler) {
      if (!window.indexedDB) { fehler(new Error('IndexedDB fehlt')); return; }
      var req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = function (ev) {
        var d = req.result;
        if (!d.objectStoreNames.contains('eintraege')) d.createObjectStore('eintraege', { keyPath: 'id', autoIncrement: true });
        if (!d.objectStoreNames.contains('fotos')) d.createObjectStore('fotos');
        if (!d.objectStoreNames.contains('einstellungen')) d.createObjectStore('einstellungen');
        if (!d.objectStoreNames.contains('artikel')) d.createObjectStore('artikel');
        if (ev.oldVersion >= 1 && ev.oldVersion < 2) {
          // Bestehende Einträge in derselben Upgrade-Transaktion umstellen (alles oder nichts)
          var cur = req.transaction.objectStore('eintraege').openCursor();
          cur.onsuccess = function () {
            var c = cur.result;
            if (!c) return;
            var neu = eintragMigrieren(c.value);
            if (neu) c.update(neu);
            c.continue();
          };
        }
      };
      req.onsuccess = function () {
        req.result.onversionchange = function () { req.result.close(); };
        ok(req.result);
      };
      req.onerror = function () { fehler(req.error || new Error('Datenbank konnte nicht geöffnet werden')); };
      req.onblocked = function () { fehler(new Error('Datenbank ist blockiert')); };
    });
  }
  /* Führt fn(tx) in einer Transaktion aus; liefert den Rückgabewert von fn (bzw. .result eines Requests) nach Abschluss. */
  function transaktion(stores, modus, fn) {
    return new Promise(function (ok, fehler) {
      var tx;
      try { tx = db.transaction(stores, modus); } catch (e) { fehler(e); return; }
      var ergebnis;
      tx.oncomplete = function () { ok(ergebnis && typeof ergebnis === 'object' && 'result' in ergebnis && 'readyState' in ergebnis ? ergebnis.result : ergebnis); };
      tx.onerror = function () { fehler(tx.error || new Error('Speicherfehler')); };
      tx.onabort = function () { fehler(tx.error || new Error('Speichern abgebrochen')); };
      try { ergebnis = fn(tx); } catch (e) { try { tx.abort(); } catch (e2) { /* egal */ } fehler(e); }
    });
  }
  function einstellungSchreiben(schluessel, wert) {
    return transaktion('einstellungen', 'readwrite', function (tx) { tx.objectStore('einstellungen').put(wert, schluessel); });
  }
  function einstellungLoeschen(schluessel) {
    return transaktion('einstellungen', 'readwrite', function (tx) { tx.objectStore('einstellungen').delete(schluessel); });
  }
  function fotoLesen(id) {
    return transaktion('fotos', 'readonly', function (tx) { return tx.objectStore('fotos').get(id); });
  }
  function speicherFehlerText(e) {
    if (e && (e.name === 'QuotaExceededError' || /quota/i.test(String(e.message)))) {
      return 'Der Speicher des Geräts ist voll. Bitte exportieren und Platz schaffen.';
    }
    return 'Speichern hat nicht geklappt. Bitte noch einmal versuchen.';
  }

  /* ---------- Artikelliste ----------
     Kommt als Importdatei (tools/artikelliste.py) über Einstellungen -> „Artikelliste laden“.
     Die Daten sind Fremddaten: alles wird bereinigt und nur per textContent angezeigt. */
  var liste = null; // { stand, quelle, importiert, dateiname, artikel: [...], nachNummer, nachBestell, nachEan, nachNorm, lieferanten }

  function schluessel(s) { return bereinigen(s).toLowerCase(); }
  function normSchluessel(s) { return schluessel(s).replace(/[\s.\-]+/g, ''); }
  function zahlFeld(v) {
    if (typeof v === 'number') return isFinite(v) ? v : NaN;
    var t = bereinigen(v);
    if (!t) return NaN;
    return Number(t.replace(',', '.'));
  }

  /* Eine Zeile der Importdatei -> Artikel (oder null) */
  function artikelAusZeile(zeile, idx) {
    function f(name, max) { var i = idx[name]; return i == null ? '' : kurz(zeile[i], max); }
    var nummer = f('nummer', 250);
    if (!nummer) return null;
    var a = {
      nummer: nummer,
      kurztext: f('kurztext', 300),
      lieferant: f('lieferant', 80),
      lieferantNr: f('lieferantNr', 10),
      einheit: f('einheit', 12),
      einheitOriginal: f('einheitOriginal', 12),
      ve: f('ve', 12),
      bestellnummer: f('bestellnummer', 250),
      ean: f('ean', 64),
      warengruppe: f('warengruppe', 80),
      zaehleinheit: f('zaehleinheit', 12),
      zaehlinhalt: idx.zaehlinhalt == null ? 1 : zahlFeld(zeile[idx.zaehlinhalt]),
      loseEinheit: f('loseeinheit', 12),
      loseInhalt: idx.loseinhalt == null ? NaN : zahlFeld(zeile[idx.loseinhalt]),
      hinweis: f('hinweis', 400),
      inListe: true
    };
    return artikelPruefen(a);
  }
  /* Zähleinheit/Inhalt plausibel halten (auch für Kopien aus dem Entwurf) */
  function artikelPruefen(a) {
    if (!a.einheit) {
      a.zaehleinheit = '';
      a.zaehlinhalt = 1;
    } else if (!a.zaehleinheit) {
      a.zaehleinheit = a.einheit;
      a.zaehlinhalt = 1;
    } else if (a.zaehleinheit === a.einheit) {
      a.zaehlinhalt = 1;
    } else if (!(a.zaehlinhalt > 0 && a.zaehlinhalt <= 1e6)) {
      a.zaehleinheit = a.einheit;
      a.zaehlinhalt = 1;
      a.hinweis = (a.hinweis ? a.hinweis + '; ' : '') + 'Umrechnung unlesbar – in ' + a.einheit + ' zählen';
    } else {
      a.zaehlinhalt = runden(a.zaehlinhalt);
    }
    // „+ lose Stück“ nur bei Zählen in der SmartHandwerk-Einheit (Pack) mit ganzer Stückzahl je Pack
    var lj = a.loseInhalt;
    if (a.loseEinheit && a.zaehleinheit && a.zaehleinheit === a.einheit && a.loseEinheit !== a.einheit &&
        LOSE_EINHEITEN.indexOf(a.loseEinheit) >= 0 && lj >= 2 && lj <= 1e6 && Math.floor(lj) === lj) {
      a.loseInhalt = lj;
    } else {
      a.loseEinheit = '';
      a.loseInhalt = 1;
    }
    return a;
  }

  function indexEintragen(map, key, a) {
    if (!key) return;
    var l = map.get(key);
    if (l) { if (l.indexOf(a) < 0) l.push(a); } else map.set(key, [a]);
  }
  /* Baut die Liste samt Suchindex. daten = { stand, quelle, felder, artikel: [[…], …] }. Wirft Error mit Klartext. */
  function listeAufbauen(daten) {
    if (!daten || typeof daten !== 'object' || daten.format !== LISTE_FORMAT || !Array.isArray(daten.felder) || !Array.isArray(daten.artikel)) {
      throw new Error('Das ist keine Artikelliste für diese App. Bitte die Datei „artikelliste_….json“ wählen.');
    }
    if (daten.artikel.length > LISTE_MAX_ARTIKEL) throw new Error('Die Datei enthält zu viele Artikel.');
    var idx = {};
    daten.felder.forEach(function (name, i) { if (typeof name === 'string') idx[name] = i; });
    if (idx.nummer == null) throw new Error('In der Datei fehlt die Spalte „nummer“.');
    var artikel = [], zeilen = [];
    daten.artikel.forEach(function (z) {
      if (!Array.isArray(z)) return;
      var a = artikelAusZeile(z, idx);
      if (!a) return;
      artikel.push(a);
      zeilen.push(z);
    });
    if (!artikel.length) throw new Error('Die Datei enthält keine Artikel.');
    var stand = kurz(daten.stand, 10);
    return {
      stand: /^\d{4}-\d{2}-\d{2}$/.test(stand) ? stand : '',
      quelle: kurz(daten.quelle, 120),
      felder: daten.felder.slice(0, 50).map(function (x) { return kurz(x, 40); }),
      zeilen: zeilen,
      artikel: artikel
    };
  }
  function listeIndizieren(l) {
    var nachNummer = new Map(), nachBestell = new Map(), nachEan = new Map(), nachNorm = new Map();
    var lieferanten = new Map();
    l.artikel.forEach(function (a) {
      a.kNummer = schluessel(a.nummer);
      a.nNummer = normSchluessel(a.nummer);
      a.nBestell = normSchluessel(a.bestellnummer);
      a.such = (a.kurztext + ' ' + a.lieferant).toLowerCase();
      indexEintragen(nachNummer, a.kNummer, a);
      indexEintragen(nachBestell, schluessel(a.bestellnummer), a);
      indexEintragen(nachEan, schluessel(a.ean), a);
      indexEintragen(nachNorm, a.nNummer, a);
      indexEintragen(nachNorm, a.nBestell, a);
      indexEintragen(nachNorm, normSchluessel(a.ean), a);
      if (a.lieferant) lieferanten.set(a.lieferant, (lieferanten.get(a.lieferant) || 0) + 1);
    });
    l.nachNummer = nachNummer;
    l.nachBestell = nachBestell;
    l.nachEan = nachEan;
    l.nachNorm = nachNorm;
    l.lieferanten = Array.from(lieferanten.entries()).map(function (x) { return { name: x[0], anzahl: x[1] }; })
      .sort(function (a, b) { return b.anzahl - a.anzahl || a.name.localeCompare(b.name, 'de'); });
    return l;
  }
  function standText(stand) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(stand || '');
    return m ? m[3] + '.' + m[2] + '.' + m[1] : 'unbekannt';
  }
  /* Bevorzugter Lieferant zuerst, sonst Reihenfolge der Liste */
  function nachVorzug(treffer) {
    var v = zustand.aktiv.toLowerCase();
    if (!v) return treffer.slice();
    return treffer.slice().sort(function (a, b) {
      return (a.lieferant.toLowerCase() === v ? 0 : 1) - (b.lieferant.toLowerCase() === v ? 0 : 1);
    });
  }
  /* Nummer nachschlagen: exakt (Nummer, dann Bestellnummer, dann EAN), sonst ähnlich (ohne Leerzeichen/-/.) */
  function nachschlagen(eingabe) {
    if (!liste) return { stufe: 'keine', treffer: [] };
    var k = schluessel(eingabe);
    var stufen = [['nummer', liste.nachNummer], ['bestell', liste.nachBestell], ['ean', liste.nachEan]];
    for (var i = 0; i < stufen.length; i++) {
      var t = stufen[i][1].get(k);
      if (t && t.length) return { stufe: stufen[i][0], treffer: nachVorzug(t) };
    }
    var n = normSchluessel(eingabe);
    var aehnlich = n ? liste.nachNorm.get(n) : null;
    if (aehnlich && aehnlich.length) return { stufe: 'aehnlich', treffer: nachVorzug(aehnlich) };
    return { stufe: 'keine', treffer: [] };
  }
  /* Vorschläge beim Tippen: Nummer/Bestellnummer beginnt mit …, enthält …, dann Kurztext/Lieferant */
  function vorschlaege(eingabe) {
    if (!liste) return [];
    var roh = bereinigen(eingabe);
    if (roh.length < VORSCHLAG_MIN) return [];
    var n = normSchluessel(roh);
    var woerter = roh.toLowerCase().split(/\s+/).filter(Boolean);
    var v = zustand.aktiv.toLowerCase();
    var stufen = [[], [], [], []];
    var arr = liste.artikel;
    for (var i = 0; i < arr.length; i++) {
      var a = arr[i], s = -1;
      if (n && a.nNummer.indexOf(n) === 0) s = 0;
      else if (n && a.nBestell && a.nBestell.indexOf(n) === 0) s = 1;
      else if (n && (a.nNummer.indexOf(n) > 0 || (a.nBestell && a.nBestell.indexOf(n) > 0))) s = 2;
      else {
        var alle = true;
        for (var w = 0; w < woerter.length; w++) { if (a.such.indexOf(woerter[w]) < 0) { alle = false; break; } }
        if (alle) s = 3;
      }
      if (s >= 0) stufen[s].push(a);
    }
    var aus = [];
    for (var j = 0; j < stufen.length && aus.length < VORSCHLAG_MAX; j++) {
      var st = stufen[j];
      if (v) st.sort(function (a, b) { return (a.lieferant.toLowerCase() === v ? 0 : 1) - (b.lieferant.toLowerCase() === v ? 0 : 1); });
      for (var k = 0; k < st.length && aus.length < VORSCHLAG_MAX; k++) aus.push(st[k]);
    }
    return aus;
  }
  /* Kopie eines Artikels für die laufende Erfassung (ohne Suchfelder) */
  function artikelKopie(a, extra) {
    var k = {
      nummer: a.nummer, kurztext: a.kurztext, lieferant: a.lieferant, lieferantNr: a.lieferantNr || '',
      einheit: a.einheit, einheitOriginal: a.einheitOriginal || '', ve: a.ve || '',
      bestellnummer: a.bestellnummer || '', ean: a.ean || '',
      zaehleinheit: a.zaehleinheit, zaehlinhalt: a.zaehlinhalt, hinweis: a.hinweis || '',
      loseEinheit: a.loseEinheit || '', loseInhalt: a.loseEinheit ? a.loseInhalt : 1,
      inListe: !!a.inListe, foto: !!a.foto, waehlbar: !!a.waehlbar, einheitGewaehlt: !!a.einheitGewaehlt,
      eingabe: a.eingabe || '', ueber: a.ueber || ''
    };
    if (extra) Object.keys(extra).forEach(function (x) { k[x] = extra[x]; });
    return k;
  }
  /* Artikel, der nicht in der Liste steht (unbekannte Nummer oder Foto) */
  function freierArtikel(nummer, einheit, foto) {
    return {
      nummer: nummer, kurztext: '', lieferant: zustand.aktiv, lieferantNr: '',
      einheit: einheit, einheitOriginal: '', ve: '', bestellnummer: '', ean: '',
      zaehleinheit: einheit, zaehlinhalt: 1, hinweis: '', loseEinheit: '', loseInhalt: 1,
      inListe: false, foto: !!foto, waehlbar: true, einheitGewaehlt: false, eingabe: nummer, ueber: ''
    };
  }
  /* Entwurf/Datenbank -> geprüfte Artikelkopie */
  function artikelAusEntwurf(roh) {
    if (!roh || typeof roh !== 'object') return null;
    var a = artikelKopie({
      nummer: kurz(roh.nummer, 250), kurztext: kurz(roh.kurztext, 300), lieferant: kurz(roh.lieferant, 80),
      lieferantNr: kurz(roh.lieferantNr, 10), einheit: kurz(roh.einheit, 12), einheitOriginal: kurz(roh.einheitOriginal, 12),
      ve: kurz(roh.ve, 12), bestellnummer: kurz(roh.bestellnummer, 250), ean: kurz(roh.ean, 64),
      zaehleinheit: kurz(roh.zaehleinheit, 12), zaehlinhalt: zahlFeld(roh.zaehlinhalt), hinweis: kurz(roh.hinweis, 400),
      loseEinheit: kurz(roh.loseEinheit, 12), loseInhalt: zahlFeld(roh.loseInhalt),
      inListe: !!roh.inListe, foto: !!roh.foto, waehlbar: !!roh.waehlbar, einheitGewaehlt: !!roh.einheitGewaehlt,
      eingabe: kurz(roh.eingabe, 250), ueber: kurz(roh.ueber, 12)
    });
    return artikelPruefen(a);
  }
  /* „+ lose“ gibt es bei Zählen in Verpackung (Stab je 6 m: lose in m) und bei Pack mit bekannter
     Stückzahl (Pack je 100 Stück: lose in Stück, umgerechnet in Pack). Gilt für Artikel und Einträge. */
  function packLose(a) { return !!(a && a.loseEinheit && a.loseInhalt > 1 && a.zaehleinheit === a.einheit); }
  function mitLose(a) { return !!(a && a.zaehleinheit && (a.zaehleinheit !== a.einheit || packLose(a))); }
  function loseEinheitVon(a) { return packLose(a) ? a.loseEinheit : a.einheit; }
  function loseTeiler(a) { return packLose(a) ? a.loseInhalt : 1; }
  /* „(je 6 m)“ bzw. „(je 100 Stück)“; inhalt = Inhalt der Zähleinheit in der SmartHandwerk-Einheit */
  function jeText(a, inhalt) {
    return packLose(a) ? '(je ' + zahlDe(a.loseInhalt) + ' ' + anz(a.loseEinheit) + ')' : '(je ' + zahlDe(inhalt) + ' ' + anz(a.einheit) + ')';
  }
  /* Menge aus gezählt + lose; zuViel: lose Stück reichen für ein ganzes Pack */
  function mengeAus(a, inhalt, g, l) {
    var t = loseTeiler(a);
    return { gezaehlt: g, lose: mitLose(a) ? l : null, menge: runden(g * inhalt + l / t), zuViel: t > 1 && l >= t };
  }
  function feldEinheit(feld) {
    var a = zustand.artikel;
    if (!a) return '';
    return feld === 'lose' ? loseEinheitVon(a) : a.zaehleinheit;
  }
  /* Ergebnis der Eingabe: { gezaehlt, lose, menge, zuViel } oder null bei ungültiger Eingabe */
  function mengeBerechnen() {
    var a = zustand.artikel;
    if (!a || !a.zaehleinheit) return null;
    var g = zahlLesen(zustand.gezaehlt, dezimalErlaubt(a.zaehleinheit));
    var l = mitLose(a) ? zahlLesen(zustand.lose, dezimalErlaubt(loseEinheitVon(a))) : 0;
    if (isNaN(g) || isNaN(l)) return null;
    return mengeAus(a, a.zaehlinhalt, g, l);
  }
  /* „340 Stück“ bei 3 Pack je 100 + 40 lose */
  function loseGesamtText(a, m) { return zahlDe(m.gezaehlt * a.loseInhalt + m.lose) + ' ' + anz(a.loseEinheit); }
  /* „= 3,4 Pack (340 Stück)“ bzw. „= 25,5 m“ */
  function ergebnisText(a, m) {
    return '= ' + zahlDe(m.menge) + ' ' + anz(a.einheit) + (packLose(a) ? ' (' + loseGesamtText(a, m) + ')' : '');
  }
  function zuVielText(a) {
    return 'Lose höchstens ' + (a.loseInhalt - 1) + ' ' + anz(a.loseEinheit) + ' – ' + a.loseInhalt + ' ' + anz(a.loseEinheit) +
      ' sind 1 volles ' + anz(a.einheit) + ', bitte bei „' + anz(a.zaehleinheit) + '“ mitzählen.';
  }

  /* ---------- Reiter ---------- */
  function zeigeSeite(name) {
    zustand.seite = name;
    ['erfassen', 'lieferant', 'liste'].forEach(function (s) {
      $('seite-' + s).classList.toggle('versteckt', s !== name);
    });
    Array.prototype.forEach.call(document.querySelectorAll('.reiter-knopf'), function (b) {
      var an = b.getAttribute('data-seite') === name;
      b.classList.toggle('aktiv', an);
      if (an) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    });
    $('haupt').scrollTop = 0;
    window.scrollTo(0, 0);
    if (name === 'erfassen') {
      scan.fehler = false; // beim Zurückkommen die Kamera neu versuchen
      zeigeErfassen();
      if (zustand.modus === 'hand' && zustand.schritt === 'nummer') fokusNummer();
    } else {
      kameraAbgleichen();
    }
  }

  /* ---------- Anzeige ---------- */
  function zeigeKopf() {
    $('geraet-anzeige').textContent = zustand.geraet || '–';
  }

  function zeigeAktivenLieferanten() {
    $('lieferant-aktiv').textContent = zustand.aktiv || 'automatisch';
    $('lieferant-anzeige').classList.toggle('automatisch', !zustand.aktiv);
  }

  function lieferantKnopf(name, zusatz) {
    var aktiv = name === zustand.aktiv;
    return el('button', {
      type: 'button',
      class: 'knopf lieferant-knopf' + (aktiv ? ' aktiv' : ''),
      'aria-pressed': aktiv ? 'true' : 'false',
      onclick: function () { lieferantWaehlen(name); }
    }, el('span', { class: 'lk-name', text: name || 'Kein Lieferant – automatisch' }),
      zusatz ? el('small', { class: 'lk-zusatz', text: zusatz }) : null,
      aktiv ? el('span', { class: 'haken', text: '✓', 'aria-label': 'gewählt' }) : null);
  }

  function zeigeLieferanten() {
    var oben = $('lieferant-auto');
    leeren(oben);
    oben.appendChild(lieferantKnopf('', ''));

    var ausListe = $('lieferant-liste');
    leeren(ausListe);
    $('lieferant-liste-titel').classList.toggle('versteckt', !liste);
    if (liste) {
      $('lieferant-liste-titel').textContent = 'Aus der Artikelliste (' + liste.lieferanten.length + ')';
      var frag = document.createDocumentFragment();
      liste.lieferanten.forEach(function (l) {
        frag.appendChild(lieferantKnopf(l.name, l.anzahl === 1 ? '1 Artikel' : tausender(l.anzahl) + ' Artikel'));
      });
      ausListe.appendChild(frag);
    }

    var eigene = $('lieferant-eigene');
    leeren(eigene);
    if (!zustand.hersteller.length) eigene.appendChild(el('div', { class: 'leer', text: 'Keine eigenen Einträge.' }));
    zustand.hersteller.forEach(function (name) {
      eigene.appendChild(el('div', { class: 'lieferant-zeile' },
        lieferantKnopf(name, ''),
        el('button', {
          type: 'button',
          class: 'knopf lieferant-weg',
          'aria-label': name + ' löschen',
          text: '✕',
          onclick: function () { lieferantLoeschen(name); }
        })
      ));
    });
    zeigeAktivenLieferanten();
  }

  function eintragNormal(e) {
    // Einträge sind seit dem Upgrade migriert; das hier fängt nur Lücken ab
    if (e.menge != null) return e;
    var k = {};
    Object.keys(e).forEach(function (x) { k[x] = e[x]; });
    return eintragMigrieren(k) || e;
  }
  function mengeText(e) {
    return zahlDe(e.menge) + ' ' + anz(e.einheit);
  }
  function zaehlText(e) {
    // „4 Stab à 6 m + 1,5 m lose“ bzw. „3 Pack à 100 Stück + 40 Stück lose“ – nur mit Umrechnung
    if (!mitLose(e)) return '';
    var t = zahlDe(e.gezaehlt) + ' ' + anz(e.zaehleinheit) + ' à ' +
      (packLose(e) ? zahlDe(e.loseInhalt) + ' ' + anz(e.loseEinheit) : zahlDe(e.inhalt) + ' ' + anz(e.einheit));
    if (e.lose) t += ' + ' + zahlDe(e.lose) + ' ' + anz(loseEinheitVon(e)) + ' lose';
    return t;
  }

  function karte(roh) {
    var e = eintragNormal(roh);
    var mitte = el('div', { class: 'karte-mitte' },
      el('div', { class: 'karte-nummer' + (e.nummer ? '' : ' ohne'), text: e.nummer || 'ohne Nummer (Foto)' }),
      e.kurztext ? el('div', { class: 'karte-kurztext', text: e.kurztext }) : null,
      el('div', { class: 'karte-meta', text: (e.lieferant || e.hersteller || 'ohne Lieferant') + ' · ' + datumText(e.ts) + ' ' + zeitText(e.ts) }),
      e.inListe === false && e.nummer ? el('div', { class: 'karte-marke', text: 'Nicht in Artikelliste' }) : null,
      e.bemerkung ? el('div', { class: 'karte-bemerkung', text: e.bemerkung }) : null,
      el('div', { class: 'karte-knoepfe' },
        el('button', { type: 'button', class: 'knopf knopf-neutral', text: 'Bearbeiten', onclick: function () { eintragBearbeiten(e.id); } }),
        el('button', { type: 'button', class: 'knopf knopf-rot-leer', text: 'Löschen', onclick: function () { eintragLoeschen(e.id); } })
      )
    );
    var bild = null;
    if (e.hatFoto) {
      bild = el('img', { class: 'karte-bild', alt: 'Foto ansehen', onclick: function () { fotoZeigen(e.id); } });
      if (e.thumb && /^data:image\//.test(e.thumb)) bild.src = e.thumb;
    }
    var zt = zaehlText(e);
    return el('div', { class: 'karte', 'data-id': String(e.id) },
      bild,
      mitte,
      el('div', { class: 'karte-rechts' },
        el('div', { class: 'karte-stueck' }, zahlDe(e.menge), el('small', { text: ' ' + anz(e.einheit) })),
        zt ? el('div', { class: 'karte-zaehl', text: zt }) : null
      )
    );
  }

  function zeigeEintraege() {
    var n = zustand.eintraege.length;
    $('zaehler').textContent = n === 1 ? '1 Eintrag' : n + ' Einträge';
    $('reiter-zaehler').textContent = n ? String(n) : '';

    var sortiert = zustand.eintraege.slice().sort(function (a, b) { return b.ts - a.ts || b.id - a.id; });
    var ziel = $('liste');
    leeren(ziel);
    if (!n) ziel.appendChild(el('div', { class: 'leer', text: 'Noch keine Einträge.' }));
    var frag = document.createDocumentFragment();
    sortiert.forEach(function (e) { frag.appendChild(karte(e)); });
    ziel.appendChild(frag);

    var info = $('export-info');
    if (!n) info.textContent = '';
    else if (!zustand.letzterExport) info.textContent = 'Noch nicht exportiert.';
    else {
      var neu = zustand.eintraege.filter(function (e) { return (e.geaendert || e.ts) > zustand.letzterExport; }).length;
      info.textContent = 'Letzter Export: ' + datumText(zustand.letzterExport) + ' ' + zeitText(zustand.letzterExport) +
        (neu ? ' – seitdem ' + neu + ' neu/geändert.' : ' – alles exportiert.');
    }
    $('btn-export').disabled = !n || exportLaeuft;
  }

  function zeigeListenStand() {
    var t = $('artikelliste-stand');
    if (!liste) {
      t.textContent = 'Keine Artikelliste geladen – Nummern werden ohne Vorgabe erfasst.';
      t.classList.add('warnung-text');
      return;
    }
    t.classList.remove('warnung-text');
    t.textContent = 'Stand ' + standText(liste.stand) + ' · ' + tausender(liste.artikel.length) + ' Artikel' +
      (liste.importiert ? ' · geladen am ' + datumText(liste.importiert) : '');
  }

  /* ---------- Lieferant (früher „Hersteller“) ---------- */
  function lieferantSpeichern() {
    return transaktion('einstellungen', 'readwrite', function (tx) {
      var s = tx.objectStore('einstellungen');
      s.put(zustand.hersteller, 'hersteller');
      s.put(zustand.aktiv, 'aktiv');
    });
  }
  function lieferantWaehlen(name) {
    zustand.aktiv = name;
    zeigeLieferanten();
    lieferantSpeichern().then(function () {
      zeigeSeite('erfassen');
    }).catch(function (e) { fehlerMeldung(speicherFehlerText(e)); });
  }
  function lieferantHinzufuegen() {
    var feld = $('f-lieferant-neu');
    var name = kurz(feld.value, 60);
    if (!name) { feld.classList.add('fehler'); feld.focus(); return; }
    feld.classList.remove('fehler');
    var vorhanden = zustand.hersteller.filter(function (h) { return h.toLowerCase() === name.toLowerCase(); })[0];
    if (vorhanden) { fehlerMeldung('„' + vorhanden + '“ gibt es schon.'); return; }
    zustand.hersteller.push(name);
    feld.value = '';
    feld.blur();
    zeigeLieferanten();
    lieferantSpeichern().then(function () { meldung('„' + name + '“ hinzugefügt. Zum Auswählen antippen.'); })
      .catch(function (e) { fehlerMeldung(speicherFehlerText(e)); });
  }
  function lieferantLoeschen(name) {
    var anzahl = zustand.eintraege.filter(function (e) { return (e.lieferant || e.hersteller) === name; }).length;
    var text = ['Den Eintrag aus der Auswahl entfernen?'];
    if (anzahl) text.push('Die ' + anzahl + ' bereits erfassten Einträge bleiben erhalten.');
    frage('„' + name + '“ löschen?', text, 'Ja, löschen', 'knopf-rot').then(function (ja) {
      if (!ja) return;
      zustand.hersteller = zustand.hersteller.filter(function (h) { return h !== name; });
      if (zustand.aktiv === name && !(liste && liste.lieferanten.some(function (l) { return l.name === name; }))) zustand.aktiv = '';
      zeigeLieferanten();
      return lieferantSpeichern();
    }).catch(function (e) { fehlerMeldung(speicherFehlerText(e)); });
  }

  /* ---------- Gerätename ---------- */
  function geraetAbfragen(erststart) {
    var feld = el('input', {
      class: 'eingabe', type: 'text', maxlength: '40', autocomplete: 'off', 'data-fokus': true,
      placeholder: 'z. B. Max oder Tablet 2', id: 'f-geraet', enterkeyhint: 'done'
    });
    feld.value = zustand.geraet;
    enterKlicktErstenKnopf(feld);
    var fehler = el('div', { class: 'dialog-fehler' });
    var knoepfe = [{
      text: 'Übernehmen', wert: true, klasse: 'knopf-haupt',
      pruefen: function () {
        if (bereinigen(feld.value)) return true;
        feld.classList.add('fehler');
        fehler.textContent = 'Bitte einen Namen eintragen.';
        return false;
      }
    }];
    if (!erststart) knoepfe.push({ text: 'Abbrechen', wert: false, klasse: 'knopf-neutral' });
    return dialog({
      titel: erststart ? 'Willkommen!' : 'Name / Gerät ändern',
      inhalt: [
        erststart ? 'Wer zählt mit diesem Gerät? Bitte Namen oder Gerätenamen eintragen. Er steht später in der Export-Datei.'
                  : 'Der neue Name gilt für alle Einträge ab jetzt.',
        feld, fehler
      ],
      knoepfe: knoepfe,
      schliessbar: !erststart
    }).then(function (ok) {
      if (!ok) return;
      zustand.geraet = bereinigen(feld.value);
      zeigeKopf();
      return einstellungSchreiben('geraet', zustand.geraet);
    });
  }

  /* ---------- Erfassen: Anzeige und Schritte ---------- */
  function gleicheNummer(nummer, lieferant, ohneId) {
    var n = String(nummer || '').toLowerCase(), l = String(lieferant || '').toLowerCase();
    if (!n) return 0;
    return zustand.eintraege.filter(function (e) {
      if (e.id === ohneId || !e.nummer || e.nummer.toLowerCase() !== n) return false;
      var el2 = String(e.lieferant || e.hersteller || '').toLowerCase();
      return !l || !el2 || el2 === l;
    }).length;
  }

  function zeigeArtikel() {
    var a = zustand.artikel;
    var wert = $('nummer-wert');
    wert.textContent = zustand.nummer;
    wert.classList.toggle('lang', zustand.nummer.length > 12);
    $('artikel-text').textContent = a && a.kurztext ? a.kurztext : '';
    var meta = [];
    if (a && a.lieferant) meta.push(a.lieferant);
    var schon = a && zustand.schritt === 'stueck' ? gleicheNummer(zustand.nummer, a.lieferant, -1) : 0;
    if (schon) meta.push('bereits ' + schon + '× erfasst');
    $('artikel-meta').textContent = meta.join(' · ');
    var warn = $('artikel-warnung');
    var unbekannt = !!a && !a.inListe && !a.foto;
    warn.classList.toggle('versteckt', !unbekannt);
    warn.textContent = unbekannt ? (liste ? 'Nicht in Artikelliste' : 'Nicht in Artikelliste (keine Liste geladen)') : '';
    var hinweis = [];
    if (a && a.ueber === 'bestell') hinweis.push('gefunden über Bestellnummer ' + a.eingabe);
    if (a && a.ueber === 'ean') hinweis.push('gefunden über EAN ' + a.eingabe);
    if (a && a.hinweis) hinweis.push(a.hinweis);
    $('artikel-hinweis').textContent = hinweis.join(' · ');
  }

  function zeigeMenge() {
    var a = zustand.artikel;
    var block = $('eingabe');
    var banner = $('zaehl-banner');
    var lose = mitLose(a);
    block.classList.toggle('mit-lose', lose);
    banner.classList.toggle('verpackung', lose);
    banner.classList.toggle('fehlt', !!a && !a.zaehleinheit);
    banner.classList.toggle('waehlbar', !!(a && a.waehlbar));
    $('zb-einheit').textContent = a && a.zaehleinheit ? grossEinheit(a.zaehleinheit) : 'EINHEIT WÄHLEN';
    $('zb-inhalt').textContent = lose ? jeText(a, a.zaehlinhalt) : '';
    $('zb-aendern').classList.toggle('versteckt', !(a && a.waehlbar));
    var m = mengeBerechnen();
    var zuViel = !!(m && m.zuViel);
    var erg = $('zb-ergebnis');
    leeren(erg);
    if (lose && m && (zustand.gezaehlt || zustand.lose)) {
      if (zuViel) erg.textContent = 'lose max. ' + (a.loseInhalt - 1) + ' ' + anz(a.loseEinheit);
      else if (packLose(a)) {
        erg.appendChild(document.createTextNode('= ' + zahlDe(m.menge) + ' ' + anz(a.einheit)));
        erg.appendChild(el('small', { class: 'zb-stueck', text: ' (' + loseGesamtText(a, m) + ')' }));
      }
      else erg.textContent = ergebnisText(a, m);
    }
    erg.classList.toggle('zu-viel', zuViel);
    bannerEng();

    $('f-stueck').textContent = zustand.gezaehlt;
    $('f-lose').textContent = zustand.lose;
    $('mf-einheit').textContent = a ? anz(a.zaehleinheit) : '';
    $('mf-lose-einheit').textContent = a ? anz(loseEinheitVon(a)) : '';
    var feld = lose ? zustand.feld : 'gezaehlt';
    $('feld-gezaehlt').classList.toggle('aktiv', feld === 'gezaehlt');
    $('feld-lose').classList.toggle('aktiv', feld === 'lose');
    $('feld-gezaehlt').setAttribute('aria-pressed', feld === 'gezaehlt' ? 'true' : 'false');
    $('feld-lose').setAttribute('aria-pressed', feld === 'lose' ? 'true' : 'false');
    $('btn-komma').classList.toggle('versteckt', !dezimalErlaubt(feldEinheit(feld)));
  }

  /* Schmale Geräte: passt „PACK (je 100 Stück)“ nicht neben das Ergebnis, steht „(je …)“ über der Einheit
     (statt „Zählen in:“). Reicht auch das nicht (z. B. „= 12,983 Pack“ bei 320 px), wird das Ergebnis
     kleiner geschrieben – die Vorgabe „PACK (je 59 Stück)“ wird nicht abgeschnitten. */
  function bannerEng() {
    var banner = $('zaehl-banner'), zeile = banner.querySelector('.zb-zeile'), erg = $('zb-ergebnis');
    banner.classList.remove('eng');
    erg.style.fontSize = '';
    if (!$('zb-inhalt').textContent || !zeile.clientWidth) return;
    if (zeile.scrollWidth > zeile.clientWidth + 1) banner.classList.add('eng');
    for (var px = 22; px >= 12 && zeile.scrollWidth > zeile.clientWidth + 1; px -= 2) erg.style.fontSize = px + 'px';
  }

  function zeigeErfassen() {
    var seite = $('seite-erfassen');
    seite.setAttribute('data-modus', zustand.modus);
    seite.setAttribute('data-schritt', zustand.schritt);
    ['scan', 'hand'].forEach(function (m) {
      var b = $('btn-modus-' + m), an = zustand.modus === m;
      b.classList.toggle('aktiv', an);
      b.setAttribute('aria-pressed', an ? 'true' : 'false');
    });
    zeigeAktivenLieferanten();
    zeigeArtikel();
    zeigeMenge();
    zeigeFoto();
    kameraAbgleichen();
  }

  function fokusNummer() {
    try { $('f-nummer').focus(); } catch (e) { /* egal */ }
  }

  /* Bereit für den nächsten Artikel (im gewählten Modus) */
  function neuerArtikel() {
    zustand.schritt = 'nummer';
    zustand.nummer = '';
    zustand.artikel = null;
    zustand.gezaehlt = '';
    zustand.lose = '';
    zustand.feld = 'gezaehlt';
    $('f-nummer').value = '';
    $('f-nummer').classList.remove('fehler');
    $('mengen').classList.remove('fehler');
    vorschlaegeZeigen([]);
    zeigeErfassen();
    if (zustand.modus === 'hand' && zustand.seite === 'erfassen') fokusNummer();
  }

  /* Artikel steht fest: weiter zur Mengeneingabe */
  function artikelUebernehmen(a, scanWert) {
    var gleich = zustand.artikel && zustand.artikel.zaehleinheit === a.zaehleinheit && zustand.artikel.einheit === a.einheit &&
      zustand.artikel.zaehlinhalt === a.zaehlinhalt && loseEinheitVon(zustand.artikel) === loseEinheitVon(a) && loseTeiler(zustand.artikel) === loseTeiler(a);
    var behalten = zustand.schritt === 'stueck' && gleich;
    zustand.artikel = a;
    zustand.nummer = a.nummer;
    zustand.scanWert = scanWert || '';
    if (!behalten) { zustand.gezaehlt = ''; zustand.lose = ''; }
    zustand.feld = 'gezaehlt';
    zustand.schritt = 'stueck';
    $('mengen').classList.remove('fehler');
    vorschlaegeZeigen([]);
    zeigeErfassen();
    entwurfMerken();
  }

  /* Auswahl der Einheit (unbekannte Nummer, Foto, Einheit fehlt in der Liste) */
  function einheitDialog(titel, vorweg, abbrechenText) {
    var raster = el('div', { class: 'einheiten-raster' });
    EINHEITEN_WAHL.forEach(function (e) {
      raster.appendChild(dialogWahl(e, { class: 'knopf knopf-neutral einheit-wahl', 'data-einheit': e }, anz(e)));
    });
    return dialog({
      titel: titel,
      inhalt: (vorweg || []).concat([el('p', { class: 'dialog-frage', text: 'In welcher Einheit wird gezählt?' }), raster]),
      knoepfe: [{ text: abbrechenText || 'Abbrechen', wert: false, klasse: 'knopf-neutral' }]
    });
  }
  function einheitNachwaehlen(a) {
    // Einheit fehlt in der Liste: nicht raten, sondern wählen lassen
    return einheitDialog('Einheit fehlt in der Artikelliste', [
      el('p', { class: 'dialog-artikel', text: a.nummer + (a.kurztext ? ' – ' + a.kurztext : '') })
    ]).then(function (e) {
      if (!e) return null;
      a.einheit = e; a.zaehleinheit = e; a.zaehlinhalt = 1; a.loseEinheit = ''; a.loseInhalt = 1; a.einheitGewaehlt = true; a.waehlbar = true;
      return a;
    });
  }

  /* Wahl zwischen mehreren Artikeln (doppelte Nummer oder „Meinten Sie …?“) */
  function artikelWahlKnopf(a, i) {
    var bevorzugt = !!zustand.aktiv && a.lieferant.toLowerCase() === zustand.aktiv.toLowerCase();
    return dialogWahl(i, { class: 'wahl-knopf' + (bevorzugt ? ' bevorzugt' : '') },
      el('span', { class: 'wahl-kopf' }, el('span', { class: 'wahl-lieferant', text: a.lieferant || 'ohne Lieferant' }),
        el('span', { class: 'wahl-nummer', text: a.nummer })),
      el('span', { class: 'wahl-text', text: a.kurztext || '–' }),
      el('span', { class: 'wahl-einheit', text: 'Zählen in ' + (a.zaehleinheit ? anz(a.zaehleinheit) + (mitLose(a) ? ' ' + jeText(a, a.zaehlinhalt) : '') : '? (Einheit fehlt)') }));
  }

  /* Nummer (gescannt oder getippt) nachschlagen und ggf. nachfragen. Liefert true, wenn ein Artikel gewählt wurde. */
  function nummerEingegeben(roh, scanWert) {
    var eingabe = kurz(roh, 250);
    if (!eingabe || zustand.sucht) return Promise.resolve(false);
    zustand.sucht = true;
    var erg = nachschlagen(eingabe);
    var exakt = erg.stufe === 'nummer' || erg.stufe === 'bestell' || erg.stufe === 'ean';
    var ueber = erg.stufe === 'nummer' ? '' : erg.stufe;
    var weiter;
    if (exakt && erg.treffer.length === 1) {
      weiter = Promise.resolve(artikelKopie(erg.treffer[0], { eingabe: eingabe, ueber: ueber }));
    } else if (exakt) {
      weiter = dialog({
        titel: 'Welcher Artikel?',
        inhalt: [el('p', { text: (erg.stufe === 'nummer' ? 'Die Nummer „' : 'Die Bestellnummer „') + eingabe + '“ gibt es ' + erg.treffer.length + '× in der Artikelliste. Bitte den Lieferanten wählen:' }),
          el.apply(null, ['div', { class: 'wahl-liste' }].concat(erg.treffer.map(artikelWahlKnopf)))],
        knoepfe: [{ text: 'Abbrechen', wert: false, klasse: 'knopf-neutral' }]
      }).then(function (i) {
        return typeof i === 'number' ? artikelKopie(erg.treffer[i], { eingabe: eingabe, ueber: ueber }) : null;
      });
    } else if (erg.stufe === 'aehnlich') {
      var kandidaten = erg.treffer.slice(0, 8);
      weiter = dialog({
        titel: 'Meinten Sie …?',
        inhalt: [el('p', { text: '„' + eingabe + '“ steht so nicht in der Artikelliste. Ähnlich geschrieben:' }),
          el.apply(null, ['div', { class: 'wahl-liste' }].concat(kandidaten.map(artikelWahlKnopf)))],
        knoepfe: [
          { text: 'Nein – als unbekannte Nummer erfassen', wert: 'unbekannt', klasse: 'knopf-neutral' },
          { text: 'Abbrechen', wert: false, klasse: 'knopf-neutral' }
        ]
      }).then(function (i) {
        if (typeof i === 'number') return artikelKopie(kandidaten[i], { eingabe: eingabe, ueber: 'aehnlich' });
        return i === 'unbekannt' ? unbekannt(eingabe) : null;
      });
    } else {
      weiter = unbekannt(eingabe);
    }
    return weiter.then(function (a) {
      if (a && !a.zaehleinheit) return einheitNachwaehlen(a);
      return a;
    }).then(function (a) {
      zustand.sucht = false;
      if (!a) return false;
      artikelUebernehmen(a, scanWert);
      return true;
    }, function (e) {
      zustand.sucht = false;
      throw e;
    });
  }
  function unbekannt(eingabe) {
    var vorweg = [
      el('p', { class: 'warnung', text: liste ? 'Nummer „' + eingabe + '“ ist nicht in der Artikelliste (Stand ' + standText(liste.stand) + ').'
        : 'Es ist keine Artikelliste geladen. Nummer „' + eingabe + '“ wird ohne Vorgabe erfasst.' }),
      'Trotzdem erfassen? Der Eintrag wird markiert.'
    ];
    return einheitDialog('Nicht in Artikelliste', vorweg).then(function (e) {
      return e ? freierArtikel(eingabe, e, false) : null;
    });
  }

  function modusSetzen(modus) {
    if (zustand.schritt === 'foto' || zustand.modus === modus) {
      if (modus === 'hand' && zustand.schritt === 'nummer') fokusNummer();
      return;
    }
    zustand.modus = modus;
    scan.fehler = false;
    einstellungSchreiben('modus', modus).catch(function () { /* nur Komfort */ });
    if (zustand.schritt === 'nummer') neuerArtikel();
    else { zeigeErfassen(); entwurfMerken(); }
  }

  function handWeiter() {
    var feld = $('f-nummer');
    var nummer = bereinigen(feld.value);
    if (!nummer) {
      feld.classList.add('fehler');
      fehlerMeldung('Bitte zuerst die Artikelnummer eintippen.');
      fokusNummer();
      return;
    }
    feld.classList.remove('fehler');
    feld.blur();
    nummerEingegeben(nummer).then(function (ok) {
      if (!ok && zustand.schritt === 'nummer') fokusNummer();
    });
  }

  /* Vorschläge beim Tippen (ab 3 Zeichen, höchstens 6) */
  var vorschlagTimer = null;
  function vorschlagGewaehlt(a) {
    if (zustand.schritt !== 'nummer' || zustand.sucht) return;
    $('f-nummer').blur();
    var k = artikelKopie(a, { eingabe: bereinigen($('f-nummer').value), ueber: '' });
    if (k.zaehleinheit) { artikelUebernehmen(k); return; }
    zustand.sucht = true;
    einheitNachwaehlen(k).then(function (x) {
      zustand.sucht = false;
      if (x) artikelUebernehmen(x);
    });
  }
  function vorschlaegeZeigen(treffer) {
    var box = $('vorschlaege');
    leeren(box);
    box.classList.toggle('versteckt', !treffer.length);
    treffer.forEach(function (a) {
      box.appendChild(el('button', {
        type: 'button', class: 'vorschlag',
        onmousedown: function (ev) { ev.preventDefault(); }, // Tastatur bleibt bis zum Antippen offen
        onclick: function () { vorschlagGewaehlt(a); }
      },
      el('span', { class: 'vs-kopf' }, el('span', { class: 'vs-nummer', text: a.nummer }), el('span', { class: 'vs-lieferant', text: a.lieferant })),
      el('span', { class: 'vs-text', text: a.kurztext || '–' })));
    });
  }
  function vorschlaegeAktualisieren() {
    clearTimeout(vorschlagTimer);
    vorschlagTimer = setTimeout(function () {
      if (zustand.schritt !== 'nummer') return;
      vorschlaegeZeigen(vorschlaege($('f-nummer').value));
    }, 60);
  }

  function nummerKorrigieren() {
    if (zustand.sucht) return;
    var bisher = zustand.artikel && zustand.artikel.eingabe ? zustand.artikel.eingabe : zustand.nummer;
    if (zustand.modus === 'hand') {
      $('f-nummer').value = bisher;
      zustand.schritt = 'nummer';
      zustand.artikel = null;
      zustand.gezaehlt = '';
      zustand.lose = '';
      zeigeErfassen();
      entwurfMerken();
      fokusNummer();
      vorschlaegeAktualisieren();
      return;
    }
    var feld = el('input', {
      class: 'eingabe eingabe-nummer', type: 'text', id: 'f-korrektur', autocomplete: 'off', autocapitalize: 'characters',
      autocorrect: 'off', spellcheck: 'false', maxlength: '250', enterkeyhint: 'done', 'data-fokus': true,
      'aria-label': 'Artikelnummer'
    });
    feld.value = bisher;
    enterKlicktErstenKnopf(feld);
    var fehler = el('div', { class: 'dialog-fehler' });
    dialog({
      titel: 'Artikelnummer ändern',
      inhalt: [feld, fehler],
      knoepfe: [
        {
          text: 'Übernehmen', wert: true, klasse: 'knopf-haupt',
          pruefen: function () {
            if (bereinigen(feld.value)) return true;
            feld.classList.add('fehler');
            fehler.textContent = 'Bitte eine Artikelnummer eintragen.';
            return false;
          }
        },
        { text: 'Abbrechen', wert: false, klasse: 'knopf-neutral' }
      ]
    }).then(function (ok) {
      if (!ok || zustand.schritt !== 'stueck') return;
      // Neue Nummer neu nachschlagen; bei Abbruch bleibt der bisherige Artikel
      return nummerEingegeben(feld.value, zustand.scanWert);
    });
  }

  function nummerVerwerfen() {
    sperreSetzen(zustand.scanWert || zustand.nummer);
    neuerArtikel();
    entwurfMerken();
  }

  /* Einheit ändern (nur bei unbekannter Nummer, Foto oder fehlender Einheit) */
  function einheitAendern() {
    var a = zustand.artikel;
    if (!a || !a.waehlbar || zustand.sucht) return;
    zustand.sucht = true;
    einheitDialog('Einheit ändern').then(function (e) {
      zustand.sucht = false;
      if (!e || zustand.artikel !== a) return;
      a.einheit = e;
      a.zaehleinheit = e;
      a.zaehlinhalt = 1;
      a.loseEinheit = '';
      a.loseInhalt = 1;
      if (a.inListe) a.einheitGewaehlt = true;
      if (!dezimalErlaubt(e)) zustand.gezaehlt = zustand.gezaehlt.split(',')[0].replace(/^0+/, '');
      zustand.lose = '';
      zustand.feld = 'gezaehlt';
      zeigeErfassen();
      entwurfMerken();
    });
  }

  /* ---------- Ziffernblock ---------- */
  function stueckBearbeitbar() {
    return zustand.seite === 'erfassen' && !zustand.sucht && (zustand.schritt === 'stueck' || zustand.schritt === 'foto') && !!zustand.artikel;
  }
  function aktivesFeld() { return mitLose(zustand.artikel) ? zustand.feld : 'gezaehlt'; }
  function feldWaehlen(feld) {
    if (!stueckBearbeitbar()) return;
    zustand.feld = feld === 'lose' && mitLose(zustand.artikel) ? 'lose' : 'gezaehlt';
    zeigeMenge();
  }
  function ziffer(z) {
    if (!stueckBearbeitbar()) return;
    var feld = aktivesFeld();
    var dez = dezimalErlaubt(feldEinheit(feld));
    var s = zustand[feld];
    if (z === ',') {
      if (!dez || s.indexOf(',') >= 0) return;
      s = (s === '' ? '0' : s) + ',';
    } else if (s.indexOf(',') >= 0) {
      if (s.length - s.indexOf(',') - 1 >= KOMMA_STELLEN) return;
      s += z;
    } else if (s === '0') {
      if (z === '0') return;
      s = z;
    } else {
      if (s.length >= GANZ_STELLEN) return;
      if (s === '' && z === '0' && !dez) return; // ganze Zahlen ohne führende 0
      s += z;
    }
    zustand[feld] = s;
    $('mengen').classList.remove('fehler');
    zeigeMenge();
    entwurfMerken();
  }
  function zifferWeg() {
    if (!stueckBearbeitbar()) return;
    var feld = aktivesFeld();
    zustand[feld] = zustand[feld].slice(0, -1);
    zeigeMenge();
    entwurfMerken();
  }

  /* ---------- Entwurf (schützt vor Datenverlust bei Neuladen) ---------- */
  var entwurfTimer = null;
  function entwurfSchreiben() {
    clearTimeout(entwurfTimer);
    var s = zustand.schritt;
    if ((s === 'stueck' || s === 'foto') && zustand.artikel) {
      return einstellungSchreiben('entwurf', {
        v: 2,
        nummer: s === 'stueck' ? zustand.nummer : '',
        artikel: artikelKopie(zustand.artikel),
        gezaehlt: zustand.gezaehlt,
        lose: zustand.lose,
        feld: zustand.feld,
        bemerkung: s === 'foto' ? $('f-beschreibung').value : '',
        foto: s === 'foto',
        modus: zustand.modus,
        scanWert: zustand.scanWert
      });
    }
    return einstellungLoeschen('entwurf');
  }
  function entwurfMerken() {
    clearTimeout(entwurfTimer);
    entwurfTimer = setTimeout(function () {
      entwurfSchreiben().catch(function () { /* Entwurf ist nur Komfort */ });
    }, 250);
  }
  function eingabeText(s, dezimal) {
    var t = String(s == null ? '' : s).replace('.', ',');
    return isNaN(zahlLesen(t, dezimal)) ? '' : t;
  }
  /* Entwurf aus der Datenbank übernehmen (auch im Format der Vorversionen) */
  function entwurfUebernehmen(entwurf, foto) {
    entwurf = entwurf || {};
    var nummer = kurz(entwurf.nummer, 250);
    var bemerkung = bereinigen(entwurf.bemerkung);
    var a = artikelAusEntwurf(entwurf.artikel);
    var istFoto = (foto && foto.buf) || entwurf.foto;
    zustand.gezaehlt = '';
    zustand.lose = '';
    zustand.feld = entwurf.feld === 'lose' ? 'lose' : 'gezaehlt';
    if (entwurf.v !== 2) {
      // bis v7: { nummer, stueck, bemerkung, foto, modus } – gezählt wurde in Stück
      var stueck = String(entwurf.stueck == null ? '' : entwurf.stueck).replace(/\D+/g, '').replace(/^0+/, '').slice(0, GANZ_STELLEN);
      a = null;
      if (istFoto) a = freierArtikel('', 'Stück', true);
      else if (nummer) {
        var erg = nachschlagen(nummer);
        a = erg.stufe === 'nummer' && erg.treffer.length === 1 ? artikelKopie(erg.treffer[0], { eingabe: nummer }) : freierArtikel(nummer, 'Stück', false);
        if (!a.zaehleinheit) { a.einheit = 'Stück'; a.zaehleinheit = 'Stück'; a.zaehlinhalt = 1; a.einheitGewaehlt = true; a.waehlbar = true; }
      }
      if (a && a.zaehleinheit === 'Stück' && a.einheit === 'Stück') zustand.gezaehlt = stueck;
    } else if (a) {
      zustand.gezaehlt = eingabeText(entwurf.gezaehlt, dezimalErlaubt(a.zaehleinheit));
      zustand.lose = mitLose(a) ? eingabeText(entwurf.lose, dezimalErlaubt(loseEinheitVon(a))) : '';
      zustand.scanWert = kurz(entwurf.scanWert, 250);
    }
    if (istFoto) {
      if (foto && foto.buf) zustand.entwurfFoto = foto;
      zustand.schritt = 'foto';
      zustand.nummer = '';
      zustand.artikel = a && a.foto ? a : freierArtikel('', 'Stück', true);
      // v6: Foto konnte zusätzlich eine Nummer haben – sie geht nicht verloren
      $('f-beschreibung').value = nummer && entwurf.foto === undefined ? (bemerkung ? nummer + ' – ' + bemerkung : nummer) : bemerkung;
    } else if (nummer && a) {
      zustand.schritt = 'stueck';
      zustand.nummer = a.nummer || nummer;
      zustand.artikel = a;
    } else {
      zustand.gezaehlt = '';
      zustand.lose = '';
    }
  }

  /* ---------- Foto ---------- */
  function blobZuBuffer(blob) {
    if (blob.arrayBuffer) return blob.arrayBuffer();
    return new Promise(function (ok, fehler) {
      var r = new FileReader();
      r.onload = function () { ok(r.result); };
      r.onerror = function () { fehler(r.error); };
      r.readAsArrayBuffer(blob);
    });
  }
  function bildLaden(url) {
    return new Promise(function (ok, fehler) {
      var img = new Image();
      img.onload = function () { ok(img); };
      img.onerror = function () { fehler(new Error('Bild nicht lesbar')); };
      img.src = url;
    });
  }
  function aufLeinwand(img, maxKante) {
    var b = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
    var f = Math.min(1, maxKante / Math.max(b, h));
    var c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(b * f));
    c.height = Math.max(1, Math.round(h * f));
    var ctx = c.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(img, 0, 0, c.width, c.height);
    return c;
  }
  function leinwandZuBlob(c, qualitaet) {
    return new Promise(function (ok, fehler) {
      if (c.toBlob) {
        c.toBlob(function (b) { if (b) ok(b); else fehler(new Error('Bild konnte nicht gespeichert werden')); }, 'image/jpeg', qualitaet);
      } else {
        try {
          var bin = atob(c.toDataURL('image/jpeg', qualitaet).split(',')[1]);
          var arr = new Uint8Array(bin.length);
          for (var i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
          ok(new Blob([arr], { type: 'image/jpeg' }));
        } catch (e) { fehler(e); }
      }
    });
  }
  /* Verkleinert das Kamerabild auf max. 1600 px Kante (JPEG) und erzeugt ein kleines Vorschaubild. */
  function fotoVerarbeiten(datei) {
    var url = URL.createObjectURL(datei);
    return bildLaden(url).then(function (img) {
      var gross = aufLeinwand(img, FOTO_MAX_KANTE);
      var thumb = aufLeinwand(gross, VORSCHAU_KANTE).toDataURL('image/jpeg', 0.6);
      return leinwandZuBlob(gross, FOTO_QUALITAET).then(blobZuBuffer).then(function (buf) {
        gross.width = gross.height = 0; // Speicher auf iOS früh freigeben
        return { buf: buf, type: 'image/jpeg', thumb: thumb };
      });
    }).then(function (r) { URL.revokeObjectURL(url); return r; },
      function (e) { URL.revokeObjectURL(url); throw e; });
  }
  var vorschau = { foto: null, url: '' };
  function zeigeFoto() {
    var f = zustand.entwurfFoto;
    var knopf = $('btn-foto-neu');
    knopf.classList.toggle('leer', !f);
    knopf.disabled = zustand.fotoLaeuft;
    if (vorschau.foto !== f) {
      // Vorschau in voller Größe statt des kleinen Listenbilds
      if (vorschau.url) URL.revokeObjectURL(vorschau.url);
      vorschau.foto = f;
      vorschau.url = '';
      if (f) {
        try { vorschau.url = URL.createObjectURL(new Blob([f.buf], { type: f.type || 'image/jpeg' })); } catch (e) { vorschau.url = ''; }
        $('foto-bild').src = vorschau.url || f.thumb;
      } else {
        $('foto-bild').removeAttribute('src');
      }
    }
    $('foto-text-lang').textContent = zustand.fotoLaeuft ? 'Foto wird verarbeitet …' : (f ? 'Neues Foto' : 'Foto aufnehmen');
    $('foto-text-kurz').textContent = zustand.fotoLaeuft ? '…' : (f ? 'Neu' : 'Foto');
  }
  /* „Ohne Nummer – mit Foto“: öffnet sofort die Kamera des Geräts */
  function fotoStarten() {
    if (zustand.sucht) return;
    if (zustand.schritt !== 'foto') {
      zustand.schritt = 'foto';
      zustand.nummer = '';
      zustand.artikel = freierArtikel('', 'Stück', true); // Einheit wählbar, Standard Stück
      zustand.gezaehlt = '';
      zustand.lose = '';
      zustand.feld = 'gezaehlt';
      $('f-beschreibung').value = '';
      zeigeErfassen(); // stoppt die eingebettete Kamera, damit die Foto-App sie bekommt
      entwurfMerken();
    }
    fotoAufnehmen();
  }
  function fotoAufnehmen() {
    if (zustand.fotoLaeuft) return;
    var eingabe = $('f-foto');
    eingabe.value = '';
    eingabe.click();
  }
  function fotoGewaehlt() {
    var eingabe = $('f-foto');
    var datei = eingabe.files && eingabe.files[0];
    if (!datei || zustand.schritt !== 'foto') return;
    var lauf = ++zustand.fotoLauf;
    zustand.fotoLaeuft = true;
    zeigeFoto();
    fotoVerarbeiten(datei).then(function (foto) {
      if (lauf !== zustand.fotoLauf) return;
      zustand.entwurfFoto = foto;
      return einstellungSchreiben('entwurfFoto', foto).catch(function () { /* Entwurf ist nur Komfort */ });
    }).catch(function () {
      if (lauf === zustand.fotoLauf) fehlerMeldung('Das Foto konnte nicht verarbeitet werden. Bitte noch einmal aufnehmen.');
    }).then(function () {
      eingabe.value = '';
      if (lauf !== zustand.fotoLauf) return;
      zustand.fotoLaeuft = false;
      zeigeFoto();
    });
  }
  /* Kamera-App ohne Foto geschlossen: wenn noch gar kein Foto da ist, zurück zum vorherigen Modus */
  function fotoAbgebrochen() {
    if (zustand.schritt === 'foto' && !zustand.entwurfFoto && !zustand.fotoLaeuft && !zustand.gezaehlt && !$('f-beschreibung').value) {
      fotoAbbrechen();
    }
  }
  function fotoAbbrechen() {
    zustand.fotoLauf++;
    zustand.fotoLaeuft = false;
    zustand.entwurfFoto = null;
    $('f-beschreibung').value = '';
    $('f-foto').value = '';
    clearTimeout(entwurfTimer);
    transaktion('einstellungen', 'readwrite', function (tx) {
      var s = tx.objectStore('einstellungen');
      s.delete('entwurf');
      s.delete('entwurfFoto');
    }).catch(function () { /* egal */ });
    neuerArtikel();
  }
  function fotoZeigen(id) {
    fotoLesen(id).then(function (foto) {
      if (!foto) { fehlerMeldung('Foto nicht gefunden.'); return; }
      var url = URL.createObjectURL(new Blob([foto.buf], { type: foto.type || 'image/jpeg' }));
      return dialog({
        titel: 'Foto',
        inhalt: [el('img', { class: 'dialog-bild', src: url, alt: 'Foto zum Eintrag' })],
        knoepfe: [{ text: 'Schließen', wert: true, klasse: 'knopf-neutral' }]
      }).then(function () { URL.revokeObjectURL(url); });
    }).catch(function () { fehlerMeldung('Foto konnte nicht geladen werden.'); });
  }

  /* ---------- Speichern ---------- */
  function hinweisFuer(a) {
    var t = [];
    if (!a.inListe && !a.foto) t.push(liste ? 'Nicht in Artikelliste' : 'Nicht in Artikelliste (keine Liste geladen)');
    if (a.ueber === 'bestell') t.push('gefunden über Bestellnummer ' + a.eingabe);
    if (a.ueber === 'ean') t.push('gefunden über EAN ' + a.eingabe);
    if (a.ueber === 'aehnlich') t.push('Eingabe „' + a.eingabe + '“ als ' + a.nummer + ' bestätigt');
    if (a.einheitGewaehlt) t.push('Einheit beim Zählen gewählt (fehlt in Artikelliste)');
    if (a.hinweis) t.push(a.hinweis);
    return t.join('; ');
  }

  function speichern() {
    if (zustand.speichert || !stueckBearbeitbar()) return;
    // Sonst würde das Foto erst nach dem Speichern fertig und am nächsten Artikel hängen
    if (zustand.fotoLaeuft) { meldung('Das Foto wird noch verarbeitet. Bitte kurz warten und dann noch einmal „Speichern“ antippen.', { dauer: 3500 }); return; }
    var mitFoto = zustand.schritt === 'foto';
    var a = zustand.artikel;
    var nummer = mitFoto ? '' : bereinigen(zustand.nummer);
    var foto = mitFoto ? zustand.entwurfFoto : null;
    var bemerkung = mitFoto ? bereinigen($('f-beschreibung').value) : '';

    if (mitFoto && !foto) {
      fehlerMeldung('Bitte zuerst ein Foto aufnehmen.');
      return;
    }
    if (!mitFoto && !nummer) { neuerArtikel(); return; }
    if (!a.zaehleinheit) { einheitAendern(); return; }
    var m = mengeBerechnen();
    if (!m || !(m.menge > 0)) {
      $('mengen').classList.add('fehler');
      fehlerMeldung(mitLose(a) ? 'Bitte eintippen, wie viele ' + anz(a.zaehleinheit) + ' (und ggf. wie viel lose) gezählt wurden.'
        : 'Bitte die Menge in ' + anz(a.zaehleinheit) + ' eintippen (mehr als 0).');
      return;
    }
    if (m.zuViel) {
      // nicht still umrechnen: ein Tippfehler (400 statt 40) würde sonst zu 4 Pack mehr
      $('mengen').classList.add('fehler');
      zustand.feld = 'lose';
      zeigeMenge();
      fehlerMeldung(zuVielText(a));
      return;
    }

    var eintrag = {
      ts: Date.now(),
      geraet: zustand.geraet,
      lieferant: a.lieferant || '',
      nummer: nummer,
      kurztext: a.kurztext || '',
      gezaehlt: m.gezaehlt,
      zaehleinheit: a.zaehleinheit,
      inhalt: a.zaehlinhalt,
      lose: m.lose,
      menge: m.menge,
      einheit: a.einheit,
      einheitSh: a.inListe && !a.einheitGewaehlt ? (a.einheitOriginal || a.einheit) : a.einheit,
      inListe: !!a.inListe,
      hinweis: hinweisFuer(a),
      bemerkung: bemerkung,
      hatFoto: !!foto,
      thumb: foto ? foto.thumb : ''
    };
    if (packLose(a)) { eintrag.loseEinheit = a.loseEinheit; eintrag.loseInhalt = a.loseInhalt; }
    var schonDa = nummer ? gleicheNummer(nummer, eintrag.lieferant, -1) : 0;
    var vorher = { schritt: zustand.schritt, nummer: zustand.nummer, artikel: a, gezaehlt: zustand.gezaehlt, lose: zustand.lose,
      feld: zustand.feld, foto: foto, bemerkung: $('f-beschreibung').value, scanWert: zustand.scanWert };

    zustand.speichert = true;
    clearTimeout(entwurfTimer); // sonst schreibt der Timer den Entwurf nach dem Speichern zurück
    // Sofort bereit für den nächsten Artikel. Der Fokus muss noch im Tipp-Ereignis gesetzt werden,
    // sonst öffnet iOS die Tastatur nicht.
    zustand.entwurfFoto = null;
    $('f-beschreibung').value = '';
    if (nummer) sperreSetzen(zustand.scanWert || nummer);
    neuerArtikel();

    transaktion(['eintraege', 'fotos', 'einstellungen'], 'readwrite', function (tx) {
      var req = tx.objectStore('eintraege').add(eintrag);
      req.onsuccess = function () {
        eintrag.id = req.result;
        if (foto) tx.objectStore('fotos').put({ buf: foto.buf, type: foto.type }, eintrag.id);
      };
      var s = tx.objectStore('einstellungen');
      s.delete('entwurf');
      s.delete('entwurfFoto');
    }).then(function () {
      zustand.eintraege.push(eintrag);
      zeigeEintraege();
      vibrieren(80);
      var zt = mitLose(eintrag) ? zahlDe(eintrag.gezaehlt) + ' ' + anz(eintrag.zaehleinheit) + (eintrag.lose ? ' + ' + zahlDe(eintrag.lose) + ' ' + anz(loseEinheitVon(eintrag)) : '') + ' = ' : '';
      erfolg(['✓ ' + (nummer || 'Foto-Artikel'), '· ' + zt + mengeText(eintrag)],
        schonDa ? 'bereits ' + schonDa + '× erfasst' : '',
        function () { rueckgaengig(eintrag); });
    }).catch(function (e) {
      // Nichts gespeichert: Eingaben wiederherstellen
      if (zustand.schritt === 'nummer' && !zustand.nummer) {
        zustand.schritt = vorher.schritt;
        zustand.nummer = vorher.nummer;
        zustand.artikel = vorher.artikel;
        zustand.gezaehlt = vorher.gezaehlt;
        zustand.lose = vorher.lose;
        zustand.feld = vorher.feld;
        zustand.scanWert = vorher.scanWert;
        zustand.entwurfFoto = vorher.foto;
        $('f-beschreibung').value = vorher.bemerkung;
        zeigeErfassen();
        entwurfMerken();
      }
      fehlerMeldung(speicherFehlerText(e));
    }).then(function () {
      zustand.speichert = false;
    });
  }

  function rueckgaengig(eintrag) {
    if (eintrag.id == null || !eintragFinden(eintrag.id)) return;
    transaktion(['eintraege', 'fotos'], 'readwrite', function (tx) {
      tx.objectStore('eintraege').delete(eintrag.id);
      tx.objectStore('fotos').delete(eintrag.id);
    }).then(function () {
      zustand.eintraege = zustand.eintraege.filter(function (x) { return x.id !== eintrag.id; });
      zeigeEintraege();
      if (zustand.schritt === 'stueck') zeigeArtikel(); // „bereits X× erfasst“ stimmt sonst nicht mehr
      erfolg(['Entfernt:', eintrag.nummer || 'Foto-Artikel', '· ' + mengeText(eintrag)], '', null, true);
    }).catch(function (err) { fehlerMeldung(speicherFehlerText(err)); });
  }

  /* ---------- Bearbeiten / Löschen ---------- */
  function eintragFinden(id) { return zustand.eintraege.filter(function (e) { return e.id === id; })[0]; }

  function zahlFeldEingabe(id, dezimal) {
    return el('input', { class: 'eingabe', type: 'text', id: id, inputmode: dezimal ? 'decimal' : 'numeric', maxlength: '10', autocomplete: 'off' });
  }

  function eintragBearbeiten(id) {
    var roh = eintragFinden(id);
    if (!roh) return;
    var e = eintragNormal(roh);
    var mitLoseFeld = mitLose(e);
    var dezG = dezimalErlaubt(e.zaehleinheit), dezL = dezimalErlaubt(loseEinheitVon(e));
    var fNummer = el('input', { class: 'eingabe', type: 'text', id: 'b-nummer', autocomplete: 'off', autocapitalize: 'characters', autocorrect: 'off', spellcheck: 'false', maxlength: '250' });
    var fGezaehlt = zahlFeldEingabe('b-gezaehlt', dezG);
    var fLose = mitLoseFeld ? zahlFeldEingabe('b-lose', dezL) : null;
    var fBem = el('input', { class: 'eingabe', type: 'text', id: 'b-bemerkung', maxlength: '200', autocomplete: 'off' });
    var fehler = el('div', { class: 'dialog-fehler' });
    var ergebnis = el('p', { class: 'hinweis b-ergebnis' });
    fNummer.value = e.nummer;
    fGezaehlt.value = zahlDe(e.gezaehlt);
    if (fLose) fLose.value = e.lose ? zahlDe(e.lose) : '';
    fBem.value = e.bemerkung || '';
    function rechnen() {
      var g = zahlLesen(fGezaehlt.value, dezG), l = fLose ? zahlLesen(fLose.value, dezL) : 0;
      if (isNaN(g) || isNaN(l)) return null;
      return mengeAus(e, e.inhalt || 1, g, l);
    }
    function zeigen() {
      var r = rechnen();
      ergebnis.textContent = !r ? '' : r.zuViel ? 'Lose höchstens ' + (e.loseInhalt - 1) + ' ' + anz(e.loseEinheit) : ergebnisText(e, r);
    }
    fGezaehlt.addEventListener('input', zeigen);
    if (fLose) fLose.addEventListener('input', zeigen);
    zeigen();
    var inhalt = [
      el('p', { text: [e.kurztext, e.lieferant || e.hersteller, datumText(e.ts) + ' ' + zeitText(e.ts)].filter(Boolean).join(' · ') }),
      el('label', { class: 'feld-label', for: 'b-nummer', text: 'Artikelnummer' }), fNummer,
      el('label', { class: 'feld-label', for: 'b-gezaehlt', text: 'Gezählt in ' + anz(e.zaehleinheit) + (mitLoseFeld ? ' ' + jeText(e, e.inhalt) : '') }), fGezaehlt
    ];
    if (fLose) inhalt.push(el('label', { class: 'feld-label', for: 'b-lose', text: '+ lose in ' + anz(loseEinheitVon(e)) }), fLose);
    inhalt.push(ergebnis, el('label', { class: 'feld-label', for: 'b-bemerkung', text: 'Beschreibung' }), fBem, fehler);
    dialog({
      titel: 'Eintrag bearbeiten',
      inhalt: inhalt,
      knoepfe: [
        {
          text: 'Speichern', wert: true, klasse: 'knopf-haupt',
          pruefen: function () {
            [fNummer, fGezaehlt, fLose].forEach(function (f) { if (f) f.classList.remove('fehler'); });
            if (!bereinigen(fNummer.value) && !e.hatFoto) {
              fNummer.classList.add('fehler');
              fehler.textContent = 'Artikelnummer fehlt (kein Foto vorhanden).';
              return false;
            }
            var r = rechnen();
            if (!r || !(r.menge > 0)) {
              fGezaehlt.classList.add('fehler');
              if (fLose) fLose.classList.add('fehler');
              fehler.textContent = (dezG || dezL ? 'Menge: Zahl mit höchstens 3 Nachkommastellen' : 'Menge: nur ganze Zahlen') + ', zusammen mehr als 0.';
              return false;
            }
            if (r.zuViel) {
              fLose.classList.add('fehler');
              fehler.textContent = zuVielText(e);
              return false;
            }
            return true;
          }
        },
        { text: 'Abbrechen', wert: false, klasse: 'knopf-neutral' }
      ]
    }).then(function (ok) {
      if (!ok) return;
      var r = rechnen();
      var neu = {};
      Object.keys(e).forEach(function (k) { neu[k] = e[k]; });
      neu.nummer = kurz(fNummer.value, 250);
      neu.gezaehlt = r.gezaehlt;
      neu.lose = r.lose;
      neu.menge = r.menge;
      neu.bemerkung = bereinigen(fBem.value);
      neu.geaendert = Date.now();
      if (neu.nummer.toLowerCase() !== String(e.nummer || '').toLowerCase()) {
        // Einheiten bleiben, wie gezählt wurde; Kennzeichnung passend zur neuen Nummer
        var erg = neu.nummer ? nachschlagen(neu.nummer) : { stufe: 'keine', treffer: [] };
        var exakt = erg.stufe === 'nummer' || erg.stufe === 'bestell' || erg.stufe === 'ean';
        var passt = exakt ? erg.treffer.filter(function (t) {
          return t.zaehleinheit === e.zaehleinheit && t.einheit === e.einheit && loseEinheitVon(t) === loseEinheitVon(e) && loseTeiler(t) === loseTeiler(e) &&
            (!mitLose(e) || t.zaehlinhalt === e.inhalt);
        }) : [];
        var bevorzugt = passt.filter(function (t) { return t.lieferant === e.lieferant; })[0] || (passt.length === 1 ? passt[0] : null);
        if (bevorzugt) {
          neu.nummer = bevorzugt.nummer;
          neu.kurztext = bevorzugt.kurztext;
          neu.lieferant = bevorzugt.lieferant;
          neu.inListe = true;
          neu.hinweis = 'Nummer nachträglich geändert';
        } else {
          // Kurztext/Lieferant des alten Artikels dürfen nicht unter der neuen Nummer stehen bleiben
          var einer = exakt && erg.treffer.length === 1 ? erg.treffer[0] : null;
          neu.kurztext = einer ? einer.kurztext : '';
          if (einer) neu.lieferant = einer.lieferant;
          neu.inListe = neu.nummer ? exakt : false;
          neu.hinweis = 'Nummer nachträglich geändert' + (exakt ? ' – Einheit bitte prüfen' : neu.nummer ? '; Nicht in Artikelliste' : '');
        }
      }
      return transaktion('eintraege', 'readwrite', function (tx) { tx.objectStore('eintraege').put(neu); }).then(function () {
        var i = zustand.eintraege.indexOf(roh);
        if (i >= 0) zustand.eintraege[i] = neu;
        zeigeEintraege();
        meldung('Änderung gespeichert.', { ok: true });
      });
    }).catch(function (err) { fehlerMeldung(speicherFehlerText(err)); });
  }

  function eintragLoeschen(id) {
    var roh = eintragFinden(id);
    if (!roh) return;
    var e = eintragNormal(roh);
    frage('Eintrag löschen?', [
      (e.nummer || 'ohne Nummer (Foto)') + ' – ' + mengeText(e) + (e.lieferant ? ' – ' + e.lieferant : ''),
      'Das kann nicht rückgängig gemacht werden.'
    ], 'Ja, löschen', 'knopf-rot').then(function (ja) {
      if (!ja) return;
      return transaktion(['eintraege', 'fotos'], 'readwrite', function (tx) {
        tx.objectStore('eintraege').delete(id);
        tx.objectStore('fotos').delete(id);
      }).then(function () {
        zustand.eintraege = zustand.eintraege.filter(function (x) { return x.id !== id; });
        zeigeEintraege();
        meldung('Eintrag gelöscht.');
      });
    }).catch(function (err) { fehlerMeldung(speicherFehlerText(err)); });
  }

  /* ---------- Artikelliste laden (Einstellungen) ---------- */
  function dateiText(datei) {
    if (datei.text) return datei.text();
    return new Promise(function (ok, fehler) {
      var r = new FileReader();
      r.onload = function () { ok(String(r.result)); };
      r.onerror = function () { fehler(r.error || new Error('Lesefehler')); };
      r.readAsText(datei, 'utf-8');
    });
  }
  function artikellisteGewaehlt() {
    var eingabe = $('f-artikelliste');
    var datei = eingabe.files && eingabe.files[0];
    if (!datei) return;
    eingabe.value = '';
    if (datei.size > LISTE_MAX_BYTES) { fehlerMeldung('Die Datei ist zu groß für eine Artikelliste.'); return; }
    meldung('Artikelliste wird gelesen …', { dauer: 10000 });
    var neu;
    dateiText(datei).then(function (text) {
      var daten;
      try { daten = JSON.parse(text.replace(/^\uFEFF/, '')); } catch (e) {
        throw new Error('Die Datei ist keine gültige Artikelliste (kein JSON). Bitte die Datei „artikelliste_….json“ wählen.');
      }
      neu = listeAufbauen(daten);
      neu.dateiname = kurz(datei.name, 120);
      meldungWeg();
      var inhalt = [
        el('p', { class: 'dialog-artikel', text: 'Neu: Stand ' + standText(neu.stand) + ' · ' + tausender(neu.artikel.length) + ' Artikel' }),
        el('p', { class: 'hinweis', text: 'Datei: ' + neu.dateiname })
      ];
      if (liste) inhalt.push('Die bisherige Liste (Stand ' + standText(liste.stand) + ', ' + tausender(liste.artikel.length) + ' Artikel) wird komplett ersetzt. Bereits erfasste Einträge bleiben unverändert.');
      return dialog({
        titel: liste ? 'Artikelliste ersetzen?' : 'Artikelliste laden?',
        inhalt: inhalt,
        knoepfe: [
          { text: liste ? 'Ja, ersetzen' : 'Ja, laden', wert: true, klasse: 'knopf-haupt' },
          { text: 'Abbrechen', wert: false, klasse: 'knopf-neutral' }
        ]
      });
    }).then(function (ja) {
      if (!ja) return;
      var gespeichert = { stand: neu.stand, quelle: neu.quelle, dateiname: neu.dateiname, importiert: Date.now(), felder: neu.felder, artikel: neu.zeilen };
      return transaktion('artikel', 'readwrite', function (tx) {
        var s = tx.objectStore('artikel');
        s.clear();
        s.put(gespeichert, 'liste');
      }).then(function () {
        liste = listeIndizieren({ stand: neu.stand, quelle: neu.quelle, dateiname: neu.dateiname, importiert: gespeichert.importiert, artikel: neu.artikel });
        if (zustand.aktiv && zustand.hersteller.indexOf(zustand.aktiv) < 0 && !liste.lieferanten.some(function (l) { return l.name === zustand.aktiv; })) {
          zustand.aktiv = '';
          lieferantSpeichern().catch(function () { /* egal */ });
        }
        zeigeListenStand();
        zeigeLieferanten();
        zeigeErfassen();
        meldung('Artikelliste geladen: ' + tausender(liste.artikel.length) + ' Artikel', { ok: true, zusatz: 'Stand ' + standText(liste.stand), dauer: 4000 });
      }, function (e) { fehlerMeldung(speicherFehlerText(e)); });
    }).catch(function (e) {
      fehlerMeldung(e && e.message ? e.message : 'Die Artikelliste konnte nicht gelesen werden.');
    });
  }
  /* gespeicherte Liste beim Start -> Index */
  function listeAusDb(gespeichert) {
    if (!gespeichert || !Array.isArray(gespeichert.artikel)) return null;
    try {
      var l = listeAufbauen({ format: LISTE_FORMAT, stand: gespeichert.stand, quelle: gespeichert.quelle, felder: gespeichert.felder, artikel: gespeichert.artikel });
      return listeIndizieren({ stand: l.stand, quelle: l.quelle, dateiname: kurz(gespeichert.dateiname, 120), importiert: gespeichert.importiert || 0, artikel: l.artikel });
    } catch (e) { return null; }
  }

  function allesLoeschen() {
    var n = zustand.eintraege.length;
    if (!n) { meldung('Es gibt keine Einträge.'); return; }
    var offen = zustand.eintraege.filter(function (e) { return (e.geaendert || e.ts) > zustand.letzterExport; }).length;
    var inhalt = ['Damit werden alle ' + n + ' Einträge und alle Fotos von diesem Gerät entfernt.'];
    if (offen) {
      inhalt.push(el('p', {
        class: 'warnung',
        text: zustand.letzterExport
          ? 'Achtung: ' + offen + ' Einträge sind seit dem letzten Export neu oder geändert. Bitte zuerst exportieren!'
          : 'Achtung: Es wurde noch nicht exportiert. Bitte zuerst exportieren – sonst ist die Zählung verloren!'
      }));
    } else {
      inhalt.push('Letzter Export: ' + datumText(zustand.letzterExport) + ' ' + zeitText(zustand.letzterExport) +
        '. Bitte vorher prüfen, ob die Export-Datei im Büro angekommen ist.');
    }
    dialog({
      titel: 'Alles löschen?',
      inhalt: inhalt,
      knoepfe: [
        { text: 'Zuerst exportieren', wert: 'export', klasse: 'knopf-haupt' },
        { text: 'Trotzdem löschen …', wert: 'weiter', klasse: 'knopf-rot-leer' },
        { text: 'Abbrechen', wert: false, klasse: 'knopf-neutral' }
      ]
    }).then(function (wahl) {
      if (wahl === 'export') { exportieren(); return; }
      if (wahl !== 'weiter') return;
      return frage('Wirklich ALLES löschen?', [
        n + ' Einträge werden endgültig gelöscht. Das kann nicht rückgängig gemacht werden.'
      ], 'Ja, alles endgültig löschen', 'knopf-rot', 'Nein, behalten').then(function (ja) {
        if (!ja) return;
        return transaktion(['eintraege', 'fotos'], 'readwrite', function (tx) {
          tx.objectStore('eintraege').clear();
          tx.objectStore('fotos').clear();
        }).then(function () {
          zustand.eintraege = [];
          zeigeEintraege();
          meldung('Alle Einträge gelöscht.');
        });
      });
    }).catch(function (err) { fehlerMeldung(speicherFehlerText(err)); });
  }

  /* ---------- CSV ---------- */
  /* Normales Textfeld: immer in Anführungszeichen; Formel-Zeichen am Anfang werden mit ' entschärft. */
  function csvFeld(wert) {
    var s = String(wert == null ? '' : wert);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  }
  /* Artikelnummer: als Text-Formel ="…" – so behält Excel führende Nullen und lange Nummern (EAN)
     exakt bei. Der Inhalt steht als Zeichenkette in der Formel und wird nie ausgeführt. */
  function csvNummer(wert) {
    var s = String(wert == null ? '' : wert);
    if (!s) return '';
    if (s.length > 250 || /[\r\n]/.test(s)) return csvFeld(s); // Excel-Grenze für Text in Formeln
    return '"=""' + s.replace(/"/g, '""""') + '"""';
  }
  function dateiSicher(s) {
    var ers = { 'ä': 'ae', 'ö': 'oe', 'ü': 'ue', 'Ä': 'Ae', 'Ö': 'Oe', 'Ü': 'Ue', 'ß': 'ss' };
    var t = String(s).replace(/[äöüÄÖÜß]/g, function (c) { return ers[c]; })
      .replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
    return t || 'Geraet';
  }
  function fotoDateiname(e) {
    return dateiSicher(e.geraet || zustand.geraet) + '_' + ('0000' + e.id).slice(-Math.max(4, String(e.id).length)) + '.jpg';
  }
  var CSV_KOPF = ['Datum', 'Uhrzeit', 'Gerät/Mitarbeiter', 'Lieferant', 'Artikelnummer', 'Kurztext', 'Gezählt', 'Zähleinheit',
    'Inhalt je Zähleinheit', 'Lose', 'Lose-Einheit', 'Menge', 'Einheit (SmartHandwerk)', 'In Artikelliste (ja/nein)', 'Hinweis', 'Bemerkung', 'Foto-Dateiname'];
  function csvErzeugen(eintraege) {
    var zeilen = [CSV_KOPF.join(';')];
    eintraege.forEach(function (roh) {
      var e = eintragNormal(roh);
      zeilen.push([
        datumText(e.ts),
        zeitText(e.ts, true),
        csvFeld(e.geraet),
        csvFeld(e.lieferant || e.hersteller || ''),
        csvNummer(e.nummer),
        csvFeld(e.kurztext || ''),
        zahlDe(e.gezaehlt),
        csvFeld(e.zaehleinheit || ''),
        // Inhalt und Lose stehen in der Lose-Einheit: 3 Pack, Inhalt 100, Lose 40 Stück = 3,4 Pack
        zahlDe(packLose(e) ? e.loseInhalt : e.inhalt),
        e.lose == null ? '' : zahlDe(e.lose),
        csvFeld(packLose(e) ? e.loseEinheit : (e.einheitSh || e.einheit || '')),
        zahlDe(e.menge),
        csvFeld(e.einheitSh || e.einheit || ''),
        e.inListe === true ? 'ja' : e.inListe === false ? 'nein' : '',
        csvFeld(e.hinweis || ''),
        csvFeld(e.bemerkung || ''),
        e.hatFoto ? csvFeld(fotoDateiname(e)) : ''
      ].join(';'));
    });
    return '\uFEFF' + zeilen.join('\r\n') + '\r\n';
  }

  /* ---------- ZIP (ohne Kompression – JPEGs sind schon komprimiert) ---------- */
  var crcTabelle = null;
  function crc32(bytes) {
    if (!crcTabelle) {
      crcTabelle = new Uint32Array(256);
      for (var n = 0; n < 256; n++) {
        var c = n;
        for (var k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
        crcTabelle[n] = c >>> 0;
      }
    }
    var crc = 0xFFFFFFFF;
    for (var i = 0; i < bytes.length; i++) crc = crcTabelle[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }
  function utf8(text) {
    if (window.TextEncoder) return new TextEncoder().encode(text);
    var s = unescape(encodeURIComponent(text)), a = new Uint8Array(s.length);
    for (var i = 0; i < s.length; i++) a[i] = s.charCodeAt(i);
    return a;
  }
  /* dateien: [{ name, daten: Uint8Array, zeit: ms }] -> Blob */
  function zipErzeugen(dateien) {
    var teile = [], zentral = [], offset = 0;
    dateien.forEach(function (d) {
      var name = utf8(d.name);
      var t = new Date(d.zeit || Date.now());
      var dosZeit = (t.getHours() << 11) | (t.getMinutes() << 5) | (t.getSeconds() >> 1);
      var dosDatum = ((Math.max(1980, t.getFullYear()) - 1980) << 9) | ((t.getMonth() + 1) << 5) | t.getDate();
      var crc = crc32(d.daten), groesse = d.daten.length;

      var lokal = new DataView(new ArrayBuffer(30));
      lokal.setUint32(0, 0x04034b50, true);
      lokal.setUint16(4, 20, true);
      lokal.setUint16(6, 0x0800, true); // Dateinamen in UTF-8
      lokal.setUint16(8, 0, true);      // gespeichert, nicht komprimiert
      lokal.setUint16(10, dosZeit, true);
      lokal.setUint16(12, dosDatum, true);
      lokal.setUint32(14, crc, true);
      lokal.setUint32(18, groesse, true);
      lokal.setUint32(22, groesse, true);
      lokal.setUint16(26, name.length, true);
      lokal.setUint16(28, 0, true);
      teile.push(lokal.buffer, name, d.daten);

      var z = new DataView(new ArrayBuffer(46));
      z.setUint32(0, 0x02014b50, true);
      z.setUint16(4, 20, true);
      z.setUint16(6, 20, true);
      z.setUint16(8, 0x0800, true);
      z.setUint16(10, 0, true);
      z.setUint16(12, dosZeit, true);
      z.setUint16(14, dosDatum, true);
      z.setUint32(16, crc, true);
      z.setUint32(20, groesse, true);
      z.setUint32(24, groesse, true);
      z.setUint16(28, name.length, true);
      z.setUint32(42, offset, true);
      zentral.push(z.buffer, name);

      offset += 30 + name.length + groesse;
    });
    var zentralGroesse = 0;
    zentral.forEach(function (t) { zentralGroesse += t.byteLength; });
    var ende = new DataView(new ArrayBuffer(22));
    ende.setUint32(0, 0x06054b50, true);
    ende.setUint16(8, dateien.length, true);
    ende.setUint16(10, dateien.length, true);
    ende.setUint32(12, zentralGroesse, true);
    ende.setUint32(16, offset, true);
    return new Blob(teile.concat(zentral, [ende.buffer]), { type: 'application/zip' });
  }

  /* ---------- Export ---------- */
  var exportLaeuft = false;
  function exportieren() {
    if (exportLaeuft) return;
    var eintraege = zustand.eintraege.slice().sort(function (a, b) { return a.ts - b.ts || a.id - b.id; });
    if (!eintraege.length) { meldung('Es gibt noch nichts zu exportieren.'); return; }
    exportLaeuft = true;
    var knopf = $('btn-export');
    knopf.disabled = true;
    knopf.textContent = 'Export wird erstellt …';

    var jetzt = Date.now();
    var basis = 'inventur_' + dateiSicher(zustand.geraet) + '_' + datumIso(jetzt);
    var dateien = [{ name: basis + '.csv', daten: utf8(csvErzeugen(eintraege)), zeit: jetzt }];
    var mitFoto = eintraege.filter(function (e) { return e.hatFoto; });
    var fehlend = 0;

    var kette = Promise.resolve();
    mitFoto.forEach(function (e) {
      kette = kette.then(function () { return fotoLesen(e.id); }).then(function (foto) {
        if (!foto) { fehlend++; return; }
        dateien.push({ name: 'fotos/' + fotoDateiname(e), daten: new Uint8Array(foto.buf), zeit: e.ts });
      });
    });

    kette.then(function () {
      var blob = zipErzeugen(dateien);
      dateien = null;
      var zipName = basis + '.zip';
      // Als exportiert gilt erst, wenn die Datei wirklich heruntergeladen oder geteilt wurde
      var exportGemerkt = function () {
        zustand.letzterExport = jetzt;
        einstellungSchreiben('letzterExport', jetzt).catch(function () { /* egal */ });
        zeigeEintraege();
      };

      var kopf = [
        eintraege.length + (eintraege.length === 1 ? ' Eintrag' : ' Einträge') + ' und ' +
          (mitFoto.length - fehlend) + (mitFoto.length - fehlend === 1 ? ' Foto' : ' Fotos') + ' in der Datei:',
        el('p', {}, el('strong', { text: zipName }))
      ];
      if (fehlend) kopf.splice(1, 0, el('p', { class: 'warnung', text: fehlend + ' Foto(s) konnten nicht gelesen werden.' }));
      if (ANDROID) return exportDialogAndroid(blob, zipName, kopf, exportGemerkt);

      var url = URL.createObjectURL(blob);
      var inhalt = kopf.concat([
        el('a', { class: 'knopf knopf-haupt knopf-breit', id: 'export-download', href: url, download: zipName, text: 'Datei herunterladen', onclick: exportGemerkt })
      ]);

      var datei = null;
      try { datei = new File([blob], zipName, { type: 'application/zip' }); } catch (e) { datei = null; }
      var teilbar = false;
      try { teilbar = !!(datei && navigator.canShare && navigator.canShare({ files: [datei] })); } catch (e) { teilbar = false; }
      if (teilbar) {
        inhalt.push(el('button', {
          type: 'button', class: 'knopf knopf-neutral knopf-breit', id: 'export-teilen',
          text: 'Teilen / Senden …',
          onclick: function () {
            navigator.share({ files: [datei], title: zipName }).then(exportGemerkt).catch(function (err) {
              if (err && err.name !== 'AbortError') fehlerMeldung('Teilen hat nicht geklappt. Bitte „Datei herunterladen“ benutzen.');
            });
          }
        }));
      }
      inhalt.push(el('p', { class: 'hinweis', text: 'Die Daten bleiben auf dem Gerät, bis sie hier gelöscht werden.' }));

      return dialog({
        titel: 'Export fertig',
        inhalt: inhalt,
        knoepfe: [{ text: 'Schließen', wert: true, klasse: 'knopf-neutral' }]
      }).then(function () {
        setTimeout(function () { URL.revokeObjectURL(url); }, 60000); // laufenden Download nicht abschneiden
      });
    }).catch(function () {
      fehlerMeldung('Export hat nicht geklappt. Bitte noch einmal versuchen.');
    }).then(function () {
      exportLaeuft = false;
      knopf.disabled = false;
      knopf.textContent = 'Exportieren (Datei fürs Büro)';
      zeigeEintraege();
    });
  }

  /* Android-App: Blob-Downloads gehen in der WebView nicht. Die ZIP wird stückweise an die Hülle übergeben,
     die sie in „Downloads“ speichert oder über den Teilen-Dialog verschickt. */
  var EXPORT_STUECK = 768 * 1024;
  function androidExportUebergeben(blob, name) {
    var token = ANDROID.exportBeginnen(name);
    if (!token) return Promise.reject(new Error('Export-Datei konnte nicht angelegt werden'));
    var pos = 0;
    function weiter() {
      if (pos >= blob.size) {
        if (!ANDROID.exportAbschliessen(token, blob.size)) throw new Error('Export-Datei ist unvollständig');
        return token;
      }
      return new Promise(function (ok, fehler) {
        var r = new FileReader();
        r.onload = function () { var t = String(r.result); ok(t.slice(t.indexOf(',') + 1)); };
        r.onerror = function () { fehler(r.error || new Error('Lesefehler')); };
        r.readAsDataURL(blob.slice(pos, pos + EXPORT_STUECK));
      }).then(function (b64) {
        if (!ANDROID.exportTeil(token, b64)) throw new Error('Export-Datei konnte nicht geschrieben werden');
        pos += EXPORT_STUECK;
        return weiter();
      });
    }
    return Promise.resolve().then(weiter);
  }
  function exportDialogAndroid(blob, zipName, kopf, exportGemerkt) {
    return androidExportUebergeben(blob, zipName).then(function (token) {
      var ergebnis = el('p', { class: 'hinweis', id: 'export-ergebnis' });
      var speichernKnopf = el('button', {
        type: 'button', class: 'knopf knopf-haupt knopf-breit', id: 'export-speichern',
        text: 'In „Downloads“ speichern',
        onclick: function () {
          speichernKnopf.disabled = true;
          speichernKnopf.textContent = 'Wird gespeichert …';
          nativAufruf('exportSpeichern', [token]).then(function (name) {
            exportGemerkt(); // erst nach erfolgreichem Schreiben
            speichernKnopf.textContent = '✓ In „Downloads“ gespeichert';
            ergebnis.textContent = 'Gespeichert im Ordner „Downloads“ als ' + (name || zipName) + '.';
            meldung('Export gespeichert.', { ok: true, zusatz: 'Downloads/' + (name || zipName) });
          }, function (err) {
            speichernKnopf.disabled = false;
            speichernKnopf.textContent = 'In „Downloads“ speichern';
            fehlerMeldung('Speichern hat nicht geklappt' + (err && err.message ? ': ' + err.message : '.'));
          });
        }
      });
      var teilenKnopf = el('button', {
        type: 'button', class: 'knopf knopf-neutral knopf-breit', id: 'export-teilen',
        text: 'Teilen / Senden …',
        onclick: function () {
          // Antwort kommt nur, wenn im Teilen-Dialog wirklich eine App gewählt wurde
          nativAufruf('exportTeilen', [token]).then(function () {
            exportGemerkt();
            ergebnis.textContent = 'Die Datei wurde zum Senden übergeben.';
          }, function (err) {
            fehlerMeldung('Teilen hat nicht geklappt' + (err && err.message ? ': ' + err.message : '.'));
          });
        }
      });
      return dialog({
        titel: 'Export fertig',
        inhalt: kopf.concat([speichernKnopf, teilenKnopf, ergebnis,
          el('p', { class: 'hinweis', text: 'Die Daten bleiben auf dem Gerät, bis sie hier gelöscht werden.' })]),
        knoepfe: [{ text: 'Schließen', wert: true, klasse: 'knopf-neutral' }]
      });
    });
  }

  /* ---------- Scanner (Kamerabild direkt im Reiter „Erfassen“) ---------- */
  var WUNSCH_FORMATE = ['code_128', 'code_39', 'code_93', 'codabar', 'ean_13', 'ean_8', 'itf', 'upc_a', 'upc_e',
    'databar', 'databar_expanded', 'databar_limited', 'qr_code', 'micro_qr_code', 'data_matrix', 'aztec', 'pdf417'];
  var MUSS_FORMATE = ['code_128', 'code_39', 'ean_13', 'qr_code', 'data_matrix'];
  var FORMATE_2D = ['qr_code', 'micro_qr_code', 'data_matrix', 'aztec', 'pdf417'];
  var SPERRE_MS = 4000;  // gleicher Code löst frühestens nach dieser Zeit wieder aus …
  var WEG_RUNDEN = 5;    // … oder wenn er in so vielen Erkennungs-Runden hintereinander fehlte
  var WEG_MS = 800;      //     und dabei mindestens so lange aus dem Bild war

  var scan = {
    aktiv: false, stream: null, spur: null, licht: false, lauf: 0, detektor: null, nativ: false, audio: null,
    fehler: false,       // Kamerafehler wird angezeigt – nicht von selbst neu starten
    erkennen: false,     // false = Erkennung pausiert (Treffer wird gerade bearbeitet)
    sperreWert: '', sperreBis: 0, fehltRunden: 0, fehltSeit: 0
  };
  var ersatzVersprechen = null;

  function sperreSetzen(wert) {
    scan.sperreWert = wert || '';
    scan.sperreBis = Date.now() + SPERRE_MS;
    scan.fehltRunden = 0;
    scan.fehltSeit = 0;
  }
  /* Nach jeder Erkennungs-Runde: ist der gesperrte Code noch im Bild? */
  function sperrePruefen(werte, jetzt) {
    if (!scan.sperreWert) return;
    if (jetzt > scan.sperreBis) { scan.sperreWert = ''; return; }
    if (werte.indexOf(scan.sperreWert) >= 0) { scan.fehltRunden = 0; scan.fehltSeit = 0; return; }
    if (!scan.fehltSeit) scan.fehltSeit = jetzt;
    scan.fehltRunden++;
    if (scan.fehltRunden >= WEG_RUNDEN && jetzt - scan.fehltSeit >= WEG_MS) scan.sperreWert = '';
  }

  /* WebAssembly-Decoder: liegt als Base64 in index.html (Block mit id="zxing-wasm") */
  function wasmDaten() {
    var el = document.getElementById('zxing-wasm');
    var b64 = el ? el.textContent.replace(/\s+/g, '') : '';
    if (!b64) throw new Error('Scan-Decoder fehlt in index.html');
    var bin = window.atob(b64);
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }
  function formateWaehlen(unterstuetzt) {
    return WUNSCH_FORMATE.filter(function (f) { return unterstuetzt.indexOf(f) >= 0; });
  }
  /* Ersatz-Decoder (ZXing als WebAssembly, in index.html eingebettet) – für iOS und Geräte ohne eingebauten Scanner.
     wasmBinary = die Daten direkt übergeben; dann lädt die Bibliothek nichts aus dem Netz
     (locateFile liefert nur einen Namen, der nie abgerufen wird). */
  function ersatzDetektor() {
    if (!ersatzVersprechen) {
      ersatzVersprechen = Promise.resolve().then(function () {
        var api = window.BarcodeDetectionAPI;
        if (!api) throw new Error('Scan-Bibliothek fehlt in index.html');
        api.prepareZXingModule({
          overrides: { wasmBinary: wasmDaten(), locateFile: function (name) { return name; } },
          equalityFn: Object.is
        });
        return api.BarcodeDetector.getSupportedFormats().then(function (f) {
          return new api.BarcodeDetector({ formats: formateWaehlen(f) });
        });
      });
      ersatzVersprechen.catch(function () { ersatzVersprechen = null; });
    }
    return ersatzVersprechen;
  }
  function detektorHolen() {
    if (scan.detektor) return Promise.resolve(scan.detektor);
    var nativ = Promise.resolve(null);
    if ('BarcodeDetector' in window && window.BarcodeDetector.getSupportedFormats) {
      nativ = window.BarcodeDetector.getSupportedFormats().then(function (f) {
        var reicht = MUSS_FORMATE.every(function (m) { return f.indexOf(m) >= 0; });
        return reicht ? new window.BarcodeDetector({ formats: formateWaehlen(f) }) : null;
      }).catch(function () { return null; });
    }
    return nativ.then(function (d) {
      if (d) { scan.nativ = true; scan.detektor = d; return d; }
      return ersatzDetektor().then(function (e) { scan.nativ = false; scan.detektor = e; return e; });
    });
  }

  function kameraVerboten(e) {
    var n = e && e.name;
    return n === 'NotAllowedError' || n === 'SecurityError' || n === 'PermissionDeniedError';
  }
  function kameraFehlerText(e) {
    var n = e && e.name;
    if (ANDROID && kameraVerboten(e)) {
      return 'Die Kamera ist für die App nicht erlaubt. Bitte in den App-Einstellungen unter „Berechtigungen“ die Kamera erlauben – oder die Nummer eintippen.';
    }
    if (n === 'NotAllowedError' || n === 'SecurityError' || n === 'PermissionDeniedError') {
      return 'Die Kamera ist für diese Seite nicht erlaubt. Bitte in den Browser-Einstellungen den Kamera-Zugriff erlauben – oder die Nummer eintippen.';
    }
    if (n === 'NotFoundError' || n === 'OverconstrainedError' || n === 'DevicesNotFoundError') return 'Keine Kamera gefunden. Bitte die Nummer eintippen.';
    if (n === 'NotReadableError' || n === 'AbortError' || n === 'TrackStartError') return 'Die Kamera wird gerade von einer anderen App benutzt. Bitte die andere App schließen und noch einmal versuchen.';
    return 'Die Kamera konnte nicht gestartet werden. Bitte die Nummer eintippen.';
  }

  function piepen() {
    try {
      var ctx = scan.audio;
      if (!ctx || ctx.state !== 'running') return;
      var o = ctx.createOscillator(), g = ctx.createGain();
      o.type = 'square';
      o.frequency.value = 1320;
      g.gain.value = 0.15;
      o.connect(g);
      g.connect(ctx.destination);
      o.start();
      o.stop(ctx.currentTime + 0.12);
    } catch (e) { /* Ton ist nur Zugabe */ }
  }
  /* Ton muss durch ein Antippen freigeschaltet werden (iOS) */
  function tonFreischalten() {
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (AC && !scan.audio) scan.audio = new AC();
      if (scan.audio && scan.audio.state === 'suspended') scan.audio.resume();
    } catch (e) { /* egal */ }
  }

  function kameraSoll() {
    return zustand.seite === 'erfassen' && !document.hidden && !!db && !dialogOffenStart &&
      zustand.modus === 'scan' && (zustand.schritt === 'nummer' || zustand.schritt === 'stueck') && !scan.fehler;
  }
  /* Startet/stoppt die Kamera passend zum Zustand (Reiter, Modus, Schritt, Sichtbarkeit) */
  function kameraAbgleichen() {
    var soll = kameraSoll();
    if (soll && !scan.aktiv) kameraStarten();
    else if (!soll && scan.aktiv) kameraStoppen();
    var vorher = scan.erkennen;
    scan.erkennen = soll && zustand.schritt === 'nummer' && !dialogOffen && !zustand.sucht;
    if (scan.erkennen && !vorher && scan.sperreWert) sperreSetzen(scan.sperreWert); // Sperrzeit zählt ab jetzt
  }

  function kameraStoppen() {
    scan.aktiv = false;
    scan.erkennen = false;
    scan.lauf++;
    var video = $('scanner-video');
    if (scan.stream) {
      scan.stream.getTracks().forEach(function (t) { try { t.onended = null; t.stop(); } catch (e) { /* egal */ } });
    }
    scan.stream = null;
    scan.spur = null;
    scan.licht = false;
    try { video.pause(); } catch (e) { /* egal */ }
    video.srcObject = null;
    video.removeAttribute('src');
    $('btn-licht').classList.add('versteckt');
    $('kamera-text').textContent = 'Kamera ist aus';
    plattformWachHalten(false);
  }

  function kameraFehler(text, einstellungen) {
    kameraStoppen();
    scan.fehler = true;
    $('btn-kamera-einstellungen').classList.toggle('versteckt', !(ANDROID && einstellungen));
    $('kamera-fehler-text').textContent = text;
    $('kamera-fehler').classList.remove('versteckt');
    $('kamera-text').classList.add('versteckt');
  }
  function kameraNochmal() {
    scan.fehler = false;
    $('kamera-fehler').classList.add('versteckt');
    $('kamera-text').classList.remove('versteckt');
    kameraAbgleichen();
  }

  function kameraStarten() {
    if (scan.aktiv) return;
    $('kamera-fehler').classList.add('versteckt');
    $('kamera-text').classList.remove('versteckt');
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      kameraFehler(window.isSecureContext === false
        ? 'Die Kamera funktioniert nur über eine sichere Adresse (https). Bitte die Nummer eintippen.'
        : 'Dieses Gerät erlaubt hier keinen Kamera-Zugriff. Bitte die Nummer eintippen.');
      return;
    }
    scan.aktiv = true;
    var lauf = ++scan.lauf;
    var video = $('scanner-video');
    var text = $('kamera-text');
    text.textContent = 'Kamera startet …';

    var kamera = navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } }
    });
    var detektor = detektorHolen();
    detektor.catch(function () { /* wird unten behandelt */ });

    kamera.then(function (stream) {
      if (lauf !== scan.lauf) { stream.getTracks().forEach(function (t) { t.stop(); }); return; }
      scan.stream = stream;
      scan.spur = stream.getVideoTracks()[0] || null;
      plattformWachHalten(true); // Bildschirm bleibt beim Scannen an
      video.srcObject = stream;
      var p = video.play();
      if (p && p.catch) p.catch(function () { /* autoplay greift trotzdem */ });
      try {
        var faehig = scan.spur && scan.spur.getCapabilities ? scan.spur.getCapabilities() : {};
        if (faehig && faehig.torch) {
          $('btn-licht').textContent = 'Licht an';
          $('btn-licht').classList.remove('versteckt');
        }
      } catch (e) { /* kein Licht */ }
      if (scan.spur) {
        scan.spur.onended = function () {
          if (lauf === scan.lauf && scan.aktiv) kameraFehler('Die Kamera wurde beendet. Bitte noch einmal versuchen – oder die Nummer eintippen.');
        };
      }

      return detektor.then(function (d) {
        if (lauf !== scan.lauf) return;
        text.textContent = 'Code in den Rahmen halten';
        return scanSchleife(lauf, d);
      }, function () {
        if (lauf !== scan.lauf) return;
        kameraFehler('Der Scanner konnte nicht geladen werden. Bitte die App einmal mit Internet öffnen – oder die Nummer eintippen.');
      });
    }, function (e) {
      if (lauf !== scan.lauf) return;
      kameraFehler(kameraFehlerText(e), kameraVerboten(e));
    }).catch(function () {
      if (lauf !== scan.lauf) return;
      kameraFehler('Beim Scannen ist ein Fehler aufgetreten. Bitte noch einmal versuchen – oder die Nummer eintippen.');
    });
  }

  function scanSchleife(lauf, detektor) {
    var video = $('scanner-video');
    var letzter = '', fehler = 0;
    function runde() {
      if (lauf !== scan.lauf || !scan.aktiv) return Promise.resolve();
      if (!scan.erkennen) { letzter = ''; return warte(150).then(runde); }
      if (video.readyState < 2 || !video.videoWidth) return warte(100).then(runde);
      return detektor.detect(video).then(function (codes) {
        fehler = 0;
        if (lauf !== scan.lauf) return;
        if (!scan.erkennen) return runde();
        var gelesen = (codes || []).filter(function (c) { return c && c.rawValue && bereinigen(c.rawValue); });
        sperrePruefen(gelesen.map(function (c) { return bereinigen(c.rawValue); }), Date.now());
        var treffer = gelesen.filter(function (c) { return bereinigen(c.rawValue) !== scan.sperreWert; })[0];
        if (!treffer) { letzter = ''; return warte(80).then(runde); }
        // Strichcodes müssen zweimal hintereinander gleich gelesen werden (gegen Fehllesungen)
        if (FORMATE_2D.indexOf(treffer.format) < 0 && treffer.rawValue !== letzter) {
          letzter = treffer.rawValue;
          return warte(40).then(runde);
        }
        letzter = '';
        scanTreffer(treffer.rawValue);
        return warte(100).then(runde);
      }, function (e) {
        if (lauf !== scan.lauf) return;
        fehler++;
        // Eingebauter Scanner defekt/nicht verfügbar -> auf mitgelieferten Decoder umschalten
        if (scan.nativ && fehler >= 3) {
          return ersatzDetektor().then(function (ers) {
            scan.nativ = false;
            scan.detektor = ers;
            detektor = ers;
            fehler = 0;
            return runde();
          });
        }
        if (fehler >= 25) throw e;
        return warte(150).then(runde);
      });
    }
    return runde();
  }

  function scanTreffer(wert) {
    var nummer = bereinigen(wert);
    if (!nummer || zustand.schritt !== 'nummer' || dialogOffen || zustand.sucht) return;
    scan.erkennen = false; // Erkennung pausiert, bis gespeichert oder verworfen wird
    piepen();
    vibrieren(120);
    nummerEingegeben(nummer, nummer).then(function (ok) {
      if (!ok && zustand.schritt === 'nummer') { sperreSetzen(nummer); kameraAbgleichen(); } // abgebrochen: denselben Code nicht sofort wieder
    }).catch(function () { fehlerMeldung('Die Nummer konnte nicht nachgeschlagen werden.'); });
  }

  function lichtUmschalten() {
    if (!scan.spur) return;
    var an = !scan.licht;
    scan.spur.applyConstraints({ advanced: [{ torch: an }] }).then(function () {
      scan.licht = an;
      $('btn-licht').textContent = an ? 'Licht aus' : 'Licht an';
    }).catch(function () { $('btn-licht').classList.add('versteckt'); });
  }

  /* ---------- Tastatur (Ziffern, Komma, Tab = Feld wechseln, Löschen, Enter = Speichern) ---------- */
  function tasteGedrueckt(ev) {
    if (dialogOffen || !stueckBearbeitbar()) return;
    if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
    var t = ev.target, tag = t && t.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (/^[0-9]$/.test(ev.key)) { ev.preventDefault(); ziffer(ev.key); }
    else if (ev.key === ',' || ev.key === '.') { ev.preventDefault(); ziffer(','); }
    else if (ev.key === 'Tab' && mitLose(zustand.artikel)) { ev.preventDefault(); feldWaehlen(zustand.feld === 'lose' ? 'gezaehlt' : 'lose'); }
    else if (ev.key === 'Backspace' || ev.key === 'Delete') { ev.preventDefault(); zifferWeg(); }
    else if (ev.key === 'Enter') { ev.preventDefault(); speichern(); }
  }

  /* ---------- Updates: neue Version sichtbar machen, ohne Eingaben zu verlieren ---------- */
  var UPDATE_RELOAD = 'inventur-update-reload';   // sessionStorage: Zeitpunkt des letzten Update-Neuladens
  var UPDATE_EINGABE = 'inventur-update-eingabe'; // sessionStorage: angefangene Textfelder über das Neuladen retten
  var UPDATE_PRUEF_ABSTAND = 60000;
  var SEITEN_CACHE = 'inventur-seite'; // so heißt der Cache in sw.js
  var update = { reg: null, letztePruefung: 0, verfuegbar: false, laedt: false, pruefLaeuft: false };
  var startBereit = Promise.resolve();

  function sitzungLesen(k) { try { return window.sessionStorage.getItem(k); } catch (e) { return null; } }
  function sitzungSchreiben(k, v) {
    try { window.sessionStorage.setItem(k, v); return window.sessionStorage.getItem(k) === v; } catch (e) { return false; }
  }
  function sitzungLoeschen(k) { try { window.sessionStorage.removeItem(k); } catch (e) { /* egal */ } }

  /* Ist gerade etwas angefangen, das ein Neuladen stören würde? */
  function eingabeLaeuft() {
    if (!db || dialogOffen || dialogOffenStart) return true;
    if (zustand.speichert || zustand.fotoLaeuft) return true;
    if (zustand.sucht || zustand.schritt !== 'nummer' || zustand.nummer || zustand.gezaehlt || zustand.entwurfFoto) return true;
    if (bereinigen($('f-nummer').value) || bereinigen($('f-beschreibung').value) || bereinigen($('f-lieferant-neu').value)) return true;
    if (erfolgRueckgaengig) return true; // „Rückgängig“ ist noch möglich
    return false;
  }

  function updateBalkenZeigen() {
    update.verfuegbar = true;
    $('update-balken').classList.remove('versteckt');
  }

  /* Entwurf sichern, dann neu laden */
  function updateLaden() {
    if (update.laedt) return;
    if (zustand.speichert || zustand.fotoLaeuft) {
      meldung(zustand.fotoLaeuft ? 'Das Foto wird noch verarbeitet. Bitte gleich noch einmal tippen.' : 'Es wird noch gespeichert. Bitte gleich noch einmal tippen.', { dauer: 3500 });
      return;
    }
    update.laedt = true;
    sitzungSchreiben(UPDATE_RELOAD, String(Date.now()));
    sitzungSchreiben(UPDATE_EINGABE, JSON.stringify({
      nummer: zustand.schritt === 'nummer' ? $('f-nummer').value : '',
      herstellerNeu: $('f-lieferant-neu').value
    }));
    var sichern = db ? entwurfSchreiben() : Promise.resolve();
    sichern.catch(function () { /* Entwurf ist nur Komfort */ }).then(function () { location.reload(); });
  }

  /* Neue Version liegt vor (neue index.html auf dem Webspace oder neuer Service Worker) */
  function updateUebernommen() {
    if (update.verfuegbar || update.laedt) return;
    startBereit.then(function () {
      if (update.verfuegbar || update.laedt) return;
      var letzter = sitzungLesen(UPDATE_RELOAD);
      // Endlos-Schutz: nur automatisch neu laden, wenn das nicht gerade erst passiert ist
      // (und sessionStorage funktioniert – sonst lässt sich das nicht prüfen).
      var autoErlaubt = sitzungSchreiben('inventur-update-test', '1') &&
        !(letzter && Date.now() - Number(letzter) < 30000);
      sitzungLoeschen('inventur-update-test');
      if (autoErlaubt && !eingabeLaeuft()) updateLaden();
      else updateBalkenZeigen();
    });
  }

  /* Steht auf dem Webspace eine andere Version als die laufende? Liest nur den Anfang von index.html
     (die Versionsnummer steht ganz oben) und bricht dann ab. */
  function versionAufWebspace() {
    if (!window.fetch || !window.TextDecoder) return Promise.resolve(null);
    var muster = /<meta name="inventur-version" content="([^"]{1,40})"/;
    return fetch(location.href.split('#')[0], { cache: 'no-store', credentials: 'same-origin' }).then(function (r) {
      if (!r.ok || !r.body || !r.body.getReader) return null;
      var leser = r.body.getReader(), dec = new TextDecoder(), text = '';
      function weiter() {
        return leser.read().then(function (t) {
          if (!t.done) text += dec.decode(t.value, { stream: true });
          var m = muster.exec(text);
          if (m || t.done || text.length > 16384) {
            leser.cancel().catch(function () { /* egal */ });
            return m ? m[1] : null;
          }
          return weiter();
        });
      }
      return weiter();
    });
  }

  /* Beim Öffnen/Zurückholen (höchstens einmal pro Minute) nach einer neuen Version sehen */
  function updatePruefen() {
    if (document.visibilityState !== 'visible' || !/^https?:$/.test(location.protocol)) return;
    var jetzt = Date.now();
    if (jetzt - update.letztePruefung < UPDATE_PRUEF_ABSTAND || update.pruefLaeuft) return;
    update.letztePruefung = jetzt;
    if (update.reg) update.reg.update().catch(function () { /* offline – später wieder */ });
    update.pruefLaeuft = true;
    versionAufWebspace().then(function (v) {
      if (v && v !== VERSION) updateUebernommen();
    }, function () { /* offline – später wieder */ }).then(function () { update.pruefLaeuft = false; });
  }

  /* Nach einem Update-Neuladen die angefangenen Textfelder zurückholen */
  function updateEingabeZurueck() {
    var roh = sitzungLesen(UPDATE_EINGABE);
    if (!roh) return;
    sitzungLoeschen(UPDATE_EINGABE);
    var e;
    try { e = JSON.parse(roh) || {}; } catch (x) { return; }
    if (typeof e.nummer === 'string' && e.nummer && zustand.schritt === 'nummer') $('f-nummer').value = e.nummer.slice(0, 250);
    if (typeof e.herstellerNeu === 'string' && e.herstellerNeu) $('f-lieferant-neu').value = e.herstellerNeu.slice(0, 60);
  }

  /* Zustand der Offline-Funktion unter „Einstellungen“ anzeigen */
  function offlineStatus(text) { $('offline-status').textContent = text; }

  /* Liegt die Seite schon im Gerät? Wenn nicht, ein paar Mal nachsehen (sw.js legt sie gleich ab). */
  function offlineBereitPruefen(reg, versuch) {
    caches.match(reg.scope, { cacheName: SEITEN_CACHE }).then(function (treffer) {
      if (treffer) { offlineStatus('Offline bereit'); return; }
      offlineStatus('Offline-Funktion wird eingerichtet …');
      if (versuch < 20) setTimeout(function () { offlineBereitPruefen(reg, versuch + 1); }, 3000);
    }, function () { offlineStatus('Offline bereit'); });
  }

  /* register() ist fehlgeschlagen: fehlt sw.js oder ist nur gerade kein Netz? */
  function offlineFehlerPruefen() {
    fetch('sw.js', { method: 'HEAD', cache: 'no-store', credentials: 'same-origin' }).then(function (r) {
      if (r.status === 404 || r.status === 410) offlineStatus('Offline-Funktion aus: sw.js fehlt auf dem Webspace');
      else offlineStatus('Offline-Funktion aus: sw.js lässt sich nicht einrichten');
    }, function () {
      offlineStatus('Offline-Funktion noch nicht eingerichtet (kein Internet)');
    });
  }

  function serviceWorkerEinrichten() {
    if (ANDROID) { // Android-App: alles steckt in der App, kein Service Worker, keine Update-Prüfung
      offlineStatus('Android-App · läuft immer ohne Internet');
      return;
    }
    document.addEventListener('visibilitychange', updatePruefen);
    update.letztePruefung = Date.now(); // gerade frisch geladen: erst beim nächsten Zurückholen prüfen
    if (!('serviceWorker' in navigator) || !window.caches || !/^https?:$/.test(location.protocol)) {
      offlineStatus('Offline-Funktion aus: von diesem Browser nicht unterstützt');
      return;
    }
    var sw = navigator.serviceWorker;
    var hatteController = !!sw.controller;
    sw.addEventListener('controllerchange', function () {
      if (!hatteController) { hatteController = true; return; } // Erststart: nichts zu tun
      updateUebernommen();
    });
    offlineStatus('Offline-Funktion wird eingerichtet …');
    window.addEventListener('load', function () {
      sw.register('sw.js', { updateViaCache: 'none' }).then(function (reg) {
        update.reg = reg;
        return sw.ready.then(function () { offlineBereitPruefen(reg, 0); });
      }).catch(function () { offlineFehlerPruefen(); }); // App läuft auch ohne
    });
  }

  /* ---------- Android: Zurück-Taste ----------
     Die Hülle ruft window.inventurZurueck() auf. Antwort 'erledigt' = in der App behandelt,
     'minimieren' = App in den Hintergrund legen (nie beenden). */
  function eingabeAngefangen() {
    return zustand.speichert || zustand.fotoLaeuft || zustand.sucht || zustand.schritt === 'stueck' || zustand.schritt === 'foto' ||
      !!bereinigen($('f-nummer').value);
  }
  function androidZurueck() {
    if (dialogOffen) {
      if (dialogOffen.schliessbar) dialogOffen.schliessen(false);
      return 'erledigt';
    }
    if (!db) return 'minimieren';
    if (zustand.seite !== 'erfassen') { zeigeSeite('erfassen'); return 'erledigt'; }
    if (!eingabeAngefangen()) return 'minimieren';
    dialog({
      titel: 'App verlassen?',
      inhalt: ['Die angefangene Eingabe bleibt erhalten und ist beim nächsten Öffnen wieder da.'],
      knoepfe: [
        { text: 'Weiter erfassen', wert: false, klasse: 'knopf-haupt' },
        { text: 'App verlassen', wert: true, klasse: 'knopf-neutral' }
      ]
    }).then(function (verlassen) {
      if (!verlassen) return;
      var sichern = zustand.schritt === 'stueck' || zustand.schritt === 'foto' ? entwurfSchreiben() : Promise.resolve();
      sichern.catch(function () { /* Entwurf ist nur Komfort */ }).then(function () {
        try { ANDROID.minimieren(); } catch (e) { /* egal */ }
      });
    });
    return 'erledigt';
  }
  if (ANDROID) window.inventurZurueck = androidZurueck;

  /* ---------- Start ---------- */
  var dialogOffenStart = false; // beim ersten Start (Name eintragen) bleibt die Kamera aus

  function ereignisse() {
    Array.prototype.forEach.call(document.querySelectorAll('.reiter-knopf'), function (b) {
      b.addEventListener('click', function () { zeigeSeite(b.getAttribute('data-seite')); });
    });
    $('lieferant-anzeige').addEventListener('click', function () { zeigeSeite('lieferant'); });

    $('btn-modus-scan').addEventListener('click', function () { modusSetzen('scan'); });
    $('btn-modus-hand').addEventListener('click', function () { modusSetzen('hand'); });

    $('btn-licht').addEventListener('click', lichtUmschalten);
    $('btn-zur-hand').addEventListener('click', function () { modusSetzen('hand'); });
    $('btn-kamera-nochmal').addEventListener('click', kameraNochmal);
    $('btn-kamera-einstellungen').addEventListener('click', function () {
      try { ANDROID.appEinstellungen(); } catch (e) { /* egal */ }
    });
    document.addEventListener('visibilitychange', kameraAbgleichen);
    window.addEventListener('resize', bannerEng);
    window.addEventListener('pagehide', function () { if (scan.aktiv) kameraStoppen(); });
    window.addEventListener('pageshow', function (ev) { if (ev.persisted) kameraAbgleichen(); });
    document.addEventListener('pointerdown', tonFreischalten, true);
    document.addEventListener('keydown', tonFreischalten, true);

    $('f-nummer').addEventListener('input', function () { this.classList.remove('fehler'); vorschlaegeAktualisieren(); });
    $('f-nummer').addEventListener('keydown', function (ev) { if (ev.key === 'Enter') { ev.preventDefault(); handWeiter(); } });
    $('btn-weiter').addEventListener('click', handWeiter);
    $('nummer-anzeige').addEventListener('click', nummerKorrigieren);
    $('btn-verwerfen').addEventListener('click', nummerVerwerfen);

    // Ziffernblock: Tasten nehmen keinen Fokus (sonst löst Enter die zuletzt getippte Taste erneut aus)
    $('tasten').addEventListener('mousedown', function (ev) { ev.preventDefault(); });
    Array.prototype.forEach.call(document.querySelectorAll('#tasten [data-ziffer]'), function (b) {
      b.addEventListener('click', function () { ziffer(b.getAttribute('data-ziffer')); });
    });
    $('btn-ziffer-weg').addEventListener('click', zifferWeg);
    $('btn-komma').addEventListener('click', function () { ziffer(','); });
    $('feld-gezaehlt').addEventListener('click', function () { feldWaehlen('gezaehlt'); });
    $('feld-lose').addEventListener('click', function () { feldWaehlen('lose'); });
    $('zaehl-banner').addEventListener('click', einheitAendern);
    $('btn-speichern').addEventListener('click', speichern);
    document.addEventListener('keydown', tasteGedrueckt);

    $('btn-foto').addEventListener('click', fotoStarten);
    $('btn-foto-neu').addEventListener('click', fotoAufnehmen);
    $('btn-foto-abbrechen').addEventListener('click', fotoAbbrechen);
    $('f-foto').addEventListener('change', fotoGewaehlt);
    $('f-foto').addEventListener('cancel', fotoAbgebrochen);
    $('f-beschreibung').addEventListener('input', entwurfMerken);
    $('f-beschreibung').addEventListener('keydown', function (ev) { if (ev.key === 'Enter') { ev.preventDefault(); this.blur(); } });

    $('btn-lieferant-neu').addEventListener('click', lieferantHinzufuegen);
    $('f-lieferant-neu').addEventListener('keydown', function (ev) { if (ev.key === 'Enter') { ev.preventDefault(); lieferantHinzufuegen(); } });
    $('f-lieferant-neu').addEventListener('input', function () { this.classList.remove('fehler'); });

    $('btn-export').addEventListener('click', exportieren);
    $('btn-geraet').addEventListener('click', function () {
      geraetAbfragen(false).catch(function (e) { fehlerMeldung(speicherFehlerText(e)); });
    });
    $('btn-alles-loeschen').addEventListener('click', allesLoeschen);
    $('btn-artikelliste').addEventListener('click', function () { $('f-artikelliste').value = ''; $('f-artikelliste').click(); });
    $('f-artikelliste').addEventListener('change', artikellisteGewaehlt);

    $('meldung').addEventListener('click', meldungWeg);
    $('update-balken').addEventListener('click', updateLaden);
    $('btn-rueckgaengig').addEventListener('click', function () {
      var fn = erfolgRueckgaengig;
      erfolgWeg();
      if (fn) fn();
    });
    $('erfolg').addEventListener('click', function (ev) { if (ev.target === this || ev.target.closest('.erfolg-text')) erfolgWeg(); });
    $('dialog-hintergrund').addEventListener('click', function (ev) {
      if (ev.target === this && dialogOffen && dialogOffen.schliessbar) dialogOffen.schliessen(false);
    });
  }

  function laden() {
    return transaktion(['eintraege', 'einstellungen', 'artikel'], 'readonly', function (tx) {
      var erg = {};
      var s = tx.objectStore('einstellungen');
      ['geraet', 'hersteller', 'aktiv', 'letzterExport', 'entwurf', 'entwurfFoto', 'modus'].forEach(function (k) {
        var r = s.get(k);
        r.onsuccess = function () { erg[k] = r.result; };
      });
      var re = tx.objectStore('eintraege').getAll();
      re.onsuccess = function () { erg.eintraege = re.result || []; };
      var ra = tx.objectStore('artikel').get('liste');
      ra.onsuccess = function () { erg.liste = ra.result; };
      return erg;
    });
  }

  function start() {
    $('version').textContent = 'Version ' + VERSION + ' · Daten liegen nur auf diesem Gerät';
    ereignisse();
    zeigeErfassen();

    var bereitMelden;
    startBereit = new Promise(function (r) { bereitMelden = r; });
    dbOeffnen().then(function (d) {
      db = d;
      return laden();
    }).then(function (erg) {
      liste = listeAusDb(erg.liste);
      zustand.geraet = erg.geraet || '';
      zustand.eintraege = erg.eintraege;
      zustand.letzterExport = erg.letzterExport || 0;
      zustand.modus = erg.modus === 'hand' ? 'hand' : 'scan';
      var ersterStart = !Array.isArray(erg.hersteller);
      zustand.hersteller = ersterStart ? STANDARD_HERSTELLER.slice() : erg.hersteller;
      var aktiv = typeof erg.aktiv === 'string' ? erg.aktiv : '';
      zustand.aktiv = zustand.hersteller.indexOf(aktiv) >= 0 || (liste && liste.lieferanten.some(function (l) { return l.name === aktiv; })) ? aktiv : '';
      entwurfUebernehmen(erg.entwurf, erg.entwurfFoto);
      updateEingabeZurueck();

      dialogOffenStart = !zustand.geraet;
      zeigeKopf();
      zeigeEintraege();
      zeigeListenStand();
      zeigeLieferanten();
      zeigeErfassen(); // startet ggf. die Kamera
      bereitMelden(); // ab hier kann ein Update entscheiden, ob neu geladen werden darf

      var weiter = ersterStart ? lieferantSpeichern() : Promise.resolve();
      return weiter.then(function () {
        if (!zustand.geraet) return geraetAbfragen(true);
      }).then(function () {
        dialogOffenStart = false;
        zeigeErfassen();
        if (zustand.modus === 'hand' && zustand.schritt === 'nummer') fokusNummer();
      });
    }).catch(function () {
      bereitMelden();
      dialog({
        titel: 'Speicher nicht verfügbar',
        inhalt: [
          'Die App kann auf diesem Gerät nichts speichern. Häufige Ursache: „Privates Surfen“ ist eingeschaltet oder der Gerätespeicher ist voll.',
          'Bitte die Seite in einem normalen Browser-Fenster öffnen und neu laden.'
        ],
        knoepfe: [{ text: 'Neu laden', wert: true, klasse: 'knopf-haupt' }],
        schliessbar: false
      }).then(function () { location.reload(); });
    });

    // Browser bitten, die Daten nicht von selbst zu löschen
    try {
      if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(function () { /* egal */ });
    } catch (e) { /* egal */ }

    // Offline-Betrieb und Updates
    serviceWorkerEinrichten();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
