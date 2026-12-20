# Inventur-App

Einfache Inventur-Erfassung für Handy und Tablet (Android und iPhone/iPad): Artikelnummer scannen
oder eintippen – die App zeigt aus der **Artikelliste** (SmartHandwerk) Kurztext, Lieferant und die
**Zähleinheit** (z. B. „Zählen in: STAB (je 6 m)“) –, Menge eintragen, speichern. Für Teile ohne
Nummer reicht ein Foto. Am Ende wird pro Gerät eine ZIP-Datei exportiert.

Alle Daten liegen nur im Browser des jeweiligen Geräts. Nach dem ersten Öffnen mit Internet
läuft die App auch im Lager ohne Netz.

Für Android gibt es zusätzlich eine **echte App zum Installieren** (`Inventur-8.apk`), siehe
[Android-App](#android-app). Sie braucht nie Internet und keinen Webspace.

## Auf den Webspace gehören genau zwei Dateien

| Datei        | Wozu                                                         |
|--------------|--------------------------------------------------------------|
| `index.html` | die komplette App (alles steckt in dieser einen Datei)       |
| `sw.js`      | macht die App offline nutzbar – wird **nie** wieder geändert |

Beide Dateien in **denselben Ordner** auf dem Webspace hochladen, z. B. nach `inventur/`.
Sonst nichts. Die Adresse ist dann z. B. `https://example.de/inventur/`.

- Die Adresse muss mit `https://` beginnen, sonst geht die Kamera nicht.
- Fehlt `sw.js`, funktioniert die App trotzdem – nur nicht ohne Netz.
- **Alte Dateien** von früheren Versionen (`app.js`, `style.css`, `manifest.webmanifest`, die
  Ordner `vendor/` und `icons/`) werden nicht mehr gebraucht. Am besten löschen; falls sie
  liegen bleiben, stören sie aber nicht.

## Update einspielen

**Nur `index.html` ersetzen.** Fertig. `sw.js` bleibt, wie sie ist.

Die Geräte holen sich die neue Version beim nächsten Öffnen mit Internet von selbst. Ist die
App gerade offen und es wird nichts eingegeben, lädt sie sich neu; sonst erscheint oben der
Balken „Neue Version verfügbar – tippen zum Laden“ (der angefangene Eintrag bleibt erhalten).

## Version prüfen

Im Reiter **Liste** ganz unten **Einstellungen** aufklappen. Dort steht z. B.

- „Version v8 · Daten liegen nur auf diesem Gerät“
- „Offline bereit“ – alles in Ordnung, die App läuft auch ohne Netz.
- „Offline-Funktion aus: sw.js fehlt auf dem Webspace“ – `sw.js` hochladen (in denselben
  Ordner wie `index.html`), dann die App einmal mit Internet neu öffnen.

Zeigt ein Gerät noch die alte Version: App ganz schließen (aus der Liste der offenen Apps
wegwischen) und mit Internet neu öffnen.

## Auf dem Gerät einrichten

1. Die Adresse auf jedem Gerät **einmal mit Internet** öffnen (iPhone/iPad: in **Safari**,
   Android: in **Chrome**) und kurz warten, bis unter Einstellungen „Offline bereit“ steht.
2. Empfohlen: über das Browsermenü auf den Startbildschirm legen (Safari: Teilen-Symbol →
   „Zum Home-Bildschirm“; Chrome: Menü ⋮ → „Zum Startbildschirm hinzufügen“).
   **Wichtig auf iPhone/iPad:** Die App vom Home-Bildschirm hat einen eigenen Datenspeicher,
   getrennt von Safari. Also entweder immer das Symbol benutzen oder immer Safari – nicht mischen.

## Benutzung

1. Beim ersten Start den **Namen bzw. Gerätenamen** eintragen (jedes Gerät einen anderen!).
2. Einmal die **Artikelliste laden** (siehe [Artikelliste aktualisieren](#artikelliste-aktualisieren)).
3. Oben zwischen **Scannen** und **Eintippen** umschalten. Die Wahl bleibt gespeichert.
   - **Scannen:** Code ins Bild halten → Artikel erscheint groß (Nummer, Kurztext, Lieferant;
     antippen = Nummer korrigieren, ✕ = verwerfen).
   - **Eintippen:** ab 3 Zeichen erscheinen bis zu 6 Vorschläge (Nummer, Kurztext, Lieferant) –
     antippen übernimmt. Oder die ganze Nummer tippen → „Weiter“. Gefunden wird über die
     Artikelnummer, die Bestellnummer oder die EAN.
4. Darunter steht groß, **worin gezählt wird**, z. B. „Zählen in: STAB (je 6 m)“ (gelb = Verpackung,
   nicht Stück!). Menge auf dem Ziffernblock eintippen, die App rechnet live um („= 24 m“).
   Angebrochene Packungen/Reststäbe ins Feld **„+ lose“** (in der SmartHandwerk-Einheit, z. B.
   4 Stab + 1,5 m = 25,5 m). Bei Pack-Artikeln mit bekannter Stückzahl („Zählen in: PACK (je 100
   Stück)“) kommen volle Packs ins Feld „Gezählt“ und einzelne Teile als **Stück** ins Feld
   „+ lose“: 3 Pack + 40 Stück = 3,4 Pack (340 Stück). Lose Stück müssen weniger als ein volles
   Pack sein, sonst lehnt die App freundlich ab (kein stilles Umrechnen – ein Tippfehler wie 400
   statt 40 wären sonst 4 Pack mehr). Komma gibt es nur bei Metern. Die Einheit PAA zeigt die App
   als **Paar** an (im Export bleibt „PAA“). → **Speichern** → sofort bereit für den nächsten Artikel.
5. Sonderfälle:
   - **Nummer mehrfach** (bei verschiedenen Lieferanten): Auswahl mit Lieferant und Kurztext.
   - **Ähnliche Nummer** (z. B. mit Bindestrich getippt): „Meinten Sie …?“ – bestätigen oder
     als unbekannt erfassen.
   - **Nicht in Artikelliste:** deutliche Warnung, dann die Einheit wählen (Stück, Pack, VE, m,
     Stab, Rolle, Set, Paar). Der Eintrag wird markiert.
6. Keine Nummer am Teil? **„Ohne Nummer – mit Foto“**: Foto machen, Beschreibung (freiwillig),
   Einheit (Standard Stück, antippen zum Ändern), Menge, **Speichern**.
7. Nach dem Speichern zeigt ein grüner Balken z. B. „✓ 4711 · 4 Stab = 24 m“ mit **Rückgängig**.
8. Reiter **Lieferant** (freiwillig): Bei Nummern aus der Liste kommt der Lieferant automatisch.
   Ein gewählter Lieferant steht bei doppelten Nummern und Vorschlägen oben und wird bei
   unbekannten Nummern eingetragen. Die bisherigen eigenen Einträge (Schüco, Dormakaba …) bleiben.
9. Reiter **Liste**: alle Einträge ansehen, bearbeiten (auch Gezählt und Lose), löschen, **exportieren**.

Gleiche Artikelnummer mehrfach erfasst = mehrere Zeilen (wird nicht automatisch addiert). Die App
zeigt vorher „bereits 2× erfasst“.

## Artikelliste aktualisieren

Die Artikelliste kommt als Datei in die App – für eine neue Liste braucht es **keine neue App-Version**.

1. **In SmartHandwerk exportieren:** die Artikelliste als Excel-Datei (`.xlsx`, Blatt „Artikelliste“
   mit den Spalten Lieferant, Nummer, Kurztext, Mengeneinheit, EAN-Nr, Bestellnummer,
   Hauptwarengruppe, Menge je Verp.-Einh., Verpackungseinheit).
2. **Importdatei erzeugen:** am PC `python3 tools/artikelliste.py Artikelliste_2026-12-18.xlsx`
   ausführen – oder die Excel-Datei Claude geben und darum bitten. Es entstehen drei Dateien:
   - `artikelliste_<Datum>.json` – **die Datei für die Geräte** (ohne Preise),
   - `pruefbericht_<Datum>.md` – was auffällig ist (unklare Einheiten, doppelte Nummern …),
   - `entfernte_artikel_<Datum>.csv` – Dienstleistungen/Platzhalter, die nicht gezählt werden.
3. **Aufs Gerät bringen:** die `.json`-Datei per Mail, Google Drive oder USB-Kabel (Ordner
   „Download“) aufs Gerät legen.
4. **Laden:** Reiter **Liste** → ganz unten **Einstellungen** → **Artikelliste laden** → Datei wählen
   → „Ja, laden“ bzw. „Ja, ersetzen“. Dort steht danach z. B. „Stand 18.12.2026 · 3.100 Artikel“.

Die neue Liste ersetzt die alte komplett. Bereits erfasste Einträge bleiben unverändert. Jedes Gerät
muss die Datei einmal laden.

So rechnet die App (aus „Mengeneinheit“, „Verpackungseinheit“, „Menge je Verp.-Einh.“):

- Weicht die Verpackung ab und ist der Inhalt größer als 1 (z. B. m / Stab / 6), wird in der
  Verpackung gezählt: 4 Stab à 6 m = 24 m; 3 Pack à 100 = 300 Stück.
- **Meterware im Gebinde** (Einheit m, Verpackung m oder Stück, Inhalt größer als 1): bis 7,5 m
  wird als **Stab**, ab 20 m als **Rolle** gezählt (z. B. m / m / 6 → Stab je 6 m; m / Stück / 100
  → Rolle je 100 m). Dazwischen wird nicht geraten: in m zählen, mit Hinweis.
- **Pack mit bekannter Stückzahl** (Einheit Pack und Verpackung Pack je N, oder Kurztext
  „1 Pack = N Stück“): volle Packs + lose Stück, die App rechnet in Pack um (3 Pack + 40 Stück bei
  100 je Pack = 3,4 Pack, auf 3 Nachkommastellen gerundet). Widersprechen sich Verpackung und
  Kurztext, werden nur volle Packs gezählt, mit Hinweis. Ohne bekannte Stückzahl: volle Packs.
- Sonst wird direkt in der SmartHandwerk-Einheit gezählt.
- Unplausibles (Inhalt 0, Inhalt 1 bei abweichender Verpackung, Meter je 10 m usw.) wird
  nicht geraten: dann wird in der SmartHandwerk-Einheit gezählt, und der Artikel bekommt einen
  Hinweis (steht im Prüfbericht, in der App und im Export). Fehlt die Einheit, wählt der Zähler sie.
- PAK/Pack → Pack, lfdm → m, Stk. → Stück. Entfernt werden Einheiten Std./km sowie erkennbare
  Leistungen (Wartung, Prüfung, Fahrt, Pauschale, Arbeitszeit, Demontage/Entsorgung) und Platzhalter.

## Export

**Liste → Exportieren** erzeugt `inventur_<Gerät>_<Datum>.zip` mit einer CSV-Datei und dem Ordner
`fotos/`. Spalten:

`Datum;Uhrzeit;Gerät/Mitarbeiter;Lieferant;Artikelnummer;Kurztext;Gezählt;Zähleinheit;Inhalt je Zähleinheit;Lose;Lose-Einheit;Menge;Einheit (SmartHandwerk);In Artikelliste (ja/nein);Hinweis;Bemerkung;Foto-Dateiname`

**Menge** ist die umgerechnete Menge in der SmartHandwerk-Einheit (z. B. 4 Stab à 6 m + 1,5 m lose
= 25,5 m). **Inhalt je Zähleinheit** und **Lose** stehen immer in der **Lose-Einheit**:

| Gezählt | Zähleinheit | Inhalt je Zähleinheit | Lose | Lose-Einheit | Menge | Einheit (SmartHandwerk) |
|---:|---|---:|---:|---|---:|---|
| 4 | Stab | 6 | 1,5 | m | 25,5 | m |
| 3 | Pack | 100 | 40 | Stück | 3,4 | Pack |
| 12 | Stück | 1 | | Stück | 12 | Stück |

Also: Gezählt × Inhalt + Lose = Menge in der Lose-Einheit (3 × 100 + 40 = 340 Stück = 3,4 Pack).
Die Lose-Einheit ist nur bei Pack-Artikeln mit Stückzahl „Stück“ (bzw. „PAA“), sonst die
SmartHandwerk-Einheit. Die Spalte „Lose-Einheit“ gibt es ab dieser Version; wer die CSV
weiterverarbeitet, liest die Spalten am besten über die Kopfzeile.

Zahlen mit deutschem Komma. Einträge aus v7 und älter: Menge = Stückzahl, Spalte
„In Artikelliste“ leer. Die CSV öffnet sich per Doppelklick in Excel. Die Artikelnummer steht
dort als `="00123"`, damit führende Nullen und lange Nummern erhalten bleiben.

Zusammenführen: alle ZIPs entpacken, die CSV-Dateien in Excel untereinander kopieren (Kopfzeile
nur einmal) – die Spalte „Gerät/Mitarbeiter“ zeigt, woher eine Zeile stammt.

## Android-App

Die Android-App ist dieselbe Inventur wie im Browser, nur fest installiert: eigenes Symbol
„Inventur“, läuft immer ohne Internet, Kamera und Export funktionieren wie gewohnt.
Geeignet ab Android 8.

### Installieren (einmal pro Gerät)

1. Die Datei `Inventur-8.apk` aufs Gerät bringen: per Link öffnen, als Mail-Anhang, über
   Google Drive oder per USB-Kabel in den Ordner „Download“ kopieren.
2. Die Datei antippen (z. B. in der App **Dateien** / **Eigene Dateien** unter „Downloads“).
3. Beim ersten Mal fragt Android: **„Aus Sicherheitsgründen ist die Installation unbekannter
   Apps aus dieser Quelle nicht erlaubt“** → **Einstellungen** → **„Dieser Quelle vertrauen“**
   bzw. **„Unbekannte Apps installieren: Zulassen“** einschalten → zurück.
   (Erlaubt wird das nur für die App, mit der die Datei geöffnet wurde, z. B. Chrome oder Dateien.)
4. **Installieren** antippen. Warnt Google Play Protect („unbekannte App“), auf
   **Trotzdem installieren** tippen – die App stammt nicht aus dem Play Store, das ist normal.
5. **Öffnen**. Beim ersten Scannen fragt die App nach der **Kamera** → **Zulassen** („Bei
   Nutzung der App“).

### Update einspielen

Einfach die **neue APK genauso drüberinstallieren** (Datei antippen → Installieren bzw.
„Aktualisieren“). **Nicht vorher deinstallieren!** Alle Einträge, Fotos und Einstellungen
bleiben erhalten. Die Version steht unter **Liste → Einstellungen**.

### Achtung: Deinstallieren löscht alle Daten

Wird die App deinstalliert (oder unter Android-Einstellungen → Apps → Inventur → Speicher
„Daten löschen“ gewählt), sind **alle Einträge und Fotos auf diesem Gerät weg**. Vorher immer
exportieren und prüfen, dass die Datei im Büro angekommen ist.

### Export in der App

**Liste → Exportieren** und dann:

- **In „Downloads“ speichern** – die ZIP-Datei liegt danach im Ordner „Download“ des Geräts
  (in der App **Dateien** unter „Downloads“), von dort per USB-Kabel oder Mail weitergeben.
- **Teilen / Senden …** – öffnet den Android-Teilen-Dialog (Mail, Drive, Teams, …).

„Exportiert“ wird erst vermerkt, wenn die Datei wirklich gespeichert wurde bzw. im
Teilen-Dialog eine App gewählt wurde.

### Bedienung

- **Zurück-Taste:** schließt zuerst offene Fenster (z. B. Foto-Ansicht), wechselt dann zum
  Reiter „Erfassen“. Läuft gerade eine Eingabe, fragt die App vorher nach. Die App wird dabei
  nie beendet, nur in den Hintergrund gelegt – angefangene Eingaben bleiben erhalten.
- Beim Scannen bleibt der Bildschirm an. Hoch- und Querformat gehen beide.
- Kamera aus Versehen verboten? Im Scanner erscheint **App-Einstellungen öffnen** → dort unter
  „Berechtigungen“ die Kamera erlauben.

Browser-Version und App haben **getrennte Daten**. Also pro Gerät nur eines von beiden benutzen
(oder vor dem Umstieg in der alten Variante exportieren).

## Wichtig: Daten liegen nur auf dem Gerät

- Keine Sicherung, kein Abgleich zwischen Geräten. **Am Ende jedes Zähltags exportieren.**
- **Browserdaten/Website-Daten löschen = Inventur weg.** Nicht im privaten Modus benutzen.
- „Alles löschen“ erst, wenn die Export-Datei im Büro angekommen und geprüft ist.

---

## Für Entwickler

- Quelltext liegt in `src/` (`index.html` als Vorlage, `app.js`, `style.css`, `sw.js`,
  `vendor/` mit der Scan-Bibliothek, `icons/`).
- `python3 build.py` (nur Standardbibliothek) erzeugt daraus im Hauptordner `index.html`
  (alles eingebettet: CSS, JS, ZXing-WebAssembly als Base64, Icons als Data-URI) und `sw.js`.
  Beide Ergebnisdateien werden mit eingecheckt.
- Die Versionsnummer steht nur in `src/index.html`: `<meta name="inventur-version" content="v8">`.
  Bei jeder Änderung hochzählen, dann `build.py` laufen lassen.
- `src/sw.js` nicht mehr ändern: Netz zuerst (max. ca. 3 s), sonst die zuletzt geladene Seite
  aus dem Cache `inventur-seite`; alte Caches `inventur-v*` werden gelöscht.
- Speicher: IndexedDB `inventur`, Version 2 (seit v8): Stores `eintraege`, `fotos`, `einstellungen`
  und `artikel` (Artikelliste, ein Datensatz `liste`). Beim Upgrade von Version 1 werden die
  Einträge in derselben Transaktion umgestellt (Lieferant = Hersteller, Menge = Stückzahl).
  Zurück auf v7 geht danach nicht mehr (v7 kann Version 2 nicht öffnen). Kein Web-Manifest (eine
  eingebettete Manifest-Datei lässt sich auf Android/iOS nicht zuverlässig nutzen).
- Lokal testen: `python3 build.py && python3 -m http.server`, dann `http://localhost:8000`.
- `tools/artikelliste.py` (Standardbibliothek, openpyxl falls vorhanden): xlsx → Importdatei
  (`format: "inventur-artikelliste"`, `felder` + `artikel` als Zeilen). Erzeugte Dateien sind
  Firmendaten und stehen in `.gitignore`. Die App prüft und bereinigt die Datei beim Laden
  (Fremddaten: Anzeige nur per `textContent`).

### Android-App bauen

- Ordner `android/`: kleines natives Android-Projekt (Java, ohne npm). Eine WebView zeigt
  dieselbe `index.html` aus den App-Assets; der Gradle-Build ruft dafür selbst
  `python3 build.py --android …` auf (ohne `sw.js`) und übernimmt das Symbol aus
  `src/icons/icon-maskable-512.png`.
- Plattform-Weichen in `src/app.js` laufen alle über `window.InventurAndroid` (Abschnitt
  „Plattform“): Export in Downloads/Teilen, Vibrieren, Bildschirm an, Zurück-Taste,
  kein Service Worker. Im Browser fehlt das Objekt, dort ändert sich nichts.
- Dateiauswahl: `<input type="file">` mit `capture` öffnet die Kamera-App, nur Bilder → Bildauswahl,
  sonst (Artikelliste `.json`) die Dokumentauswahl ohne Typfilter (`MainActivity.onShowFileChooser`).
- Version: `versionName`/`versionCode` kommen aus `<meta name="inventur-version" content="v8">`
  (v8 → „8“ bzw. 8). Für jede neue APK die Version erhöhen, sonst lehnt Android das Update ab.
- Voraussetzungen: JDK 17+, Python 3, Android-SDK mit Platform 36 (`ANDROID_HOME`).
  Gradle wird von `android/gradlew` selbst geladen.
- Bauen: `./build_apk.sh /pfad/zum/schluessel-ordner` (Ordner mit `inventur.jks` und
  `passwort.txt`) oder mit `INVENTUR_KEYSTORE` + `INVENTUR_KEYSTORE_PASSWORT` (optional
  `INVENTUR_KEY_ALIAS`, Standard `inventur`). Ergebnis: `dist/Inventur-<Version>.apk`,
  geprüft mit `apksigner verify`.
- **Der Signierschlüssel gehört nicht ins Repository** (`.gitignore`) und muss sicher
  aufbewahrt werden: Updates lassen sich nur mit demselben Schlüssel installieren.
- **Nie ändern:** applicationId `de.hinterweller.inventur` und die interne Adresse
  `https://appassets.androidplatform.net/` (`MainActivity.HOST`) – daran hängen die
  gespeicherten Daten (IndexedDB) auf den Geräten.
- minSdk 26 (Android 8), targetSdk 36. Berechtigungen: Kamera, Vibrieren, Speicher (nur
  Android 8/9, für „Downloads“), Internet (nur technisch für die WebView; fremde Adressen
  werden blockiert).
