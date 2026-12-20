#!/usr/bin/env python3
"""Artikelliste aus SmartHandwerk (xlsx) -> Importdatei für die Inventur-App.

Aufruf:
    python3 tools/artikelliste.py ARTIKELLISTE.xlsx [-o AUSGABEORDNER] [--stand JJJJ-MM-TT]

Erzeugt im Ausgabeordner (Standard: Ordner der xlsx-Datei):
    artikelliste_<stand>.json        Importdatei für die App (Einstellungen -> „Artikelliste laden“)
    pruefbericht_<stand>.md          Prüfbericht: Anzahlen, Hinweise, doppelte Nummern, Zähleinheiten
    entfernte_artikel_<stand>.csv    entfernte Dienstleistungen/Platzhalter (für Excel)

Die Importdatei enthält KEINE Preise (EK, VK, Lohn, Zeit werden nicht gelesen).

Nur Standardbibliothek; openpyxl wird benutzt, wenn vorhanden, sonst wird die xlsx-Datei selbst gelesen.

Eingabe: Blatt „Artikelliste“ mit den Spalten (Reihenfolge egal)
    Lieferant, Nummer, Kurztext, Mengeneinheit, EAN-Nr, Bestellnummer, Hauptwarengruppe,
    Menge je Verp.-Einh., Verpackungseinheit
"""
import argparse
import datetime
import json
import os
import re
import sys
import xml.etree.ElementTree as ET
import zipfile

FORMAT = 'inventur-artikelliste'
FORMAT_VERSION = 1

# Nur diese Spalten werden überhaupt gelesen – Preise und Zeiten bleiben draußen.
SPALTEN = {
    'lieferant': 'Lieferant',
    'nummer': 'Nummer',
    'kurztext': 'Kurztext',
    'einheit': 'Mengeneinheit',
    'ean': 'EAN-Nr',
    'bestellnummer': 'Bestellnummer',
    'warengruppe': 'Hauptwarengruppe',
    'inhalt': 'Menge je Verp.-Einh.',
    've': 'Verpackungseinheit',
}
PFLICHT = ('lieferant', 'nummer', 'kurztext', 'einheit')

# Reihenfolge der Felder je Artikel in der Importdatei (die App liest sie über „felder“)
# loseeinheit/loseinhalt: nur bei Pack mit bekannter Stückzahl („3 Pack + 40 Stück lose“):
# loseinhalt = Anzahl Lose-Einheiten (Stück bzw. PAA) je Pack. Ältere App-Stände ignorieren die Felder.
FELDER = ['nummer', 'kurztext', 'lieferant', 'lieferantNr', 'einheit', 'einheitOriginal', 've', 'veOriginal',
          'inhalt', 'bestellnummer', 'ean', 'warengruppe', 'zaehleinheit', 'zaehlinhalt', 'loseeinheit', 'loseinhalt',
          'hinweis']

# Einheiten normalisieren (Original bleibt in einheitOriginal/veOriginal erhalten)
EINHEIT_NORMAL = {
    'stück': 'Stück', 'stk.': 'Stück', 'stk': 'Stück', 'st.': 'Stück', 'st': 'Stück',
    'pack': 'Pack', 'pak': 'Pack', 'pck': 'Pack', 'pck.': 'Pack',
    've': 'VE',
    'm': 'm', 'lfdm': 'm', 'lfm': 'm', 'meter': 'm',
    'm²': 'm²', 'm2': 'm²', 'qm': 'm²',
    'stab': 'Stab', 'rolle': 'Rolle', 'set': 'Set', 'karton': 'Karton',
    'paa': 'PAA', 'paar': 'PAA',
}
MASS = {'m', 'm²'}                       # Maßeinheiten (Komma erlaubt)
BASIS = {'Stück', 'm', 'm²', 'PAA'}       # in diesen Einheiten darf auf eine Verpackung umgerechnet werden
GEBINDE = {'Pack', 'VE', 'Stab', 'Rolle', 'Set', 'Karton', 'Stück'}  # mögliche Lagerverpackungen
NUR_FUER_MASS = {'Stück', 'Stab', 'Rolle'}  # z. B. „Stab je 6 m“ – aber nicht „Stab je 6 Stück“
# Meterware mit Gebinde (Einheit m, Verpackung m oder Stück, Inhalt > 1): bis 7,5 m Stab, ab 20 m Rolle
STAB_BIS_M = 7.5
ROLLE_AB_M = 20.0
# Einheit, in der bei Pack mit bekannter Stückzahl lose gezählt wird (aus dem Kurztext)
LOSE_AUS_TEXT = {'stück': 'Stück', 'stk': 'Stück', 'stk.': 'Stück', 'paar': 'PAA'}

# Dienstleistungen / Platzhalter (bewusst eng gefasst: im Zweifel bleibt der Artikel drin)
DIENST_EINHEITEN = {'std.', 'std', 'km'}
DIENST_TEXT = [
    (re.compile(r'\bwartung\b|^wartun\b', re.I), 'Leistung: Wartung'),
    (re.compile(r'prüfung\b', re.I), 'Leistung: Prüfung'),
    (re.compile(r'fahrtkosten|anfahrt', re.I), 'Leistung: Fahrt'),
    (re.compile(r'pauschale\b', re.I), 'Leistung: Pauschale'),
    (re.compile(r'arbeitszeit|stundensatz|technikerstunde', re.I), 'Leistung: Arbeitszeit'),
    (re.compile(r'^demontage\b|\bentsorgung\b', re.I), 'Leistung: Demontage/Entsorgung'),
    (re.compile(r'zur bestellung beim systemhersteller', re.I), 'Platzhalter (Bestellung beim Systemhersteller)'),
    (re.compile(r'^abschlagssumme\b', re.I), 'Abrechnungsposition'),
]

PACK_IM_TEXT = re.compile(r'1\s*(?:Pack|PAK|VE)\s*=\s*(\d+)\s*(Stück|Stk\.?|Paar|Meter|m)\b', re.I)


# ---------------------------------------------------------------- xlsx lesen
def xlsx_lesen(pfad, blatt):
    try:
        import openpyxl  # noqa: F401
    except ImportError:
        return xlsx_lesen_selbst(pfad, blatt)
    import openpyxl
    wb = openpyxl.load_workbook(pfad, read_only=True, data_only=True)
    if blatt not in wb.sheetnames:
        sys.exit('Fehler: Blatt „%s“ fehlt in %s' % (blatt, pfad))
    zeilen = [list(z) for z in wb[blatt].iter_rows(values_only=True)]
    wb.close()
    return zeilen


def xlsx_lesen_selbst(pfad, blatt):
    """Minimaler xlsx-Leser (ohne openpyxl): gemeinsame Texte, Inline-Texte, Zahlen."""
    ns = {'m': 'http://schemas.openxmlformats.org/spreadsheetml/2006/main',
          'r': 'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
          'rel': 'http://schemas.openxmlformats.org/package/2006/relationships'}
    with zipfile.ZipFile(pfad) as z:
        namen = set(z.namelist())
        texte = []
        if 'xl/sharedStrings.xml' in namen:
            for si in ET.fromstring(z.read('xl/sharedStrings.xml')).findall('m:si', ns):
                texte.append(''.join(t.text or '' for t in si.iter('{%s}t' % ns['m'])))
        wb = ET.fromstring(z.read('xl/workbook.xml'))
        rels = ET.fromstring(z.read('xl/_rels/workbook.xml.rels'))
        ziele = {r.get('Id'): r.get('Target') for r in rels.findall('rel:Relationship', ns)}
        ziel = None
        for s in wb.find('m:sheets', ns).findall('m:sheet', ns):
            if s.get('name') == blatt:
                ziel = ziele.get(s.get('{%s}id' % ns['r']))
        if not ziel:
            sys.exit('Fehler: Blatt „%s“ fehlt in %s' % (blatt, pfad))
        ziel = ziel.lstrip('/')
        if not ziel.startswith('xl/'):
            ziel = 'xl/' + ziel
        daten = ET.fromstring(z.read(ziel))
    zeilen = []
    for row in daten.iter('{%s}row' % ns['m']):
        werte = {}
        for c in row.findall('m:c', ns):
            ref = c.get('r') or ''
            buchst = re.match(r'[A-Z]+', ref).group(0)
            spalte = 0
            for ch in buchst:
                spalte = spalte * 26 + ord(ch) - 64
            typ = c.get('t')
            v = c.find('m:v', ns)
            if typ == 's':
                wert = texte[int(v.text)] if v is not None else None
            elif typ == 'inlineStr':
                wert = ''.join(t.text or '' for t in c.iter('{%s}t' % ns['m']))
            elif v is not None:
                wert = v.text
                if typ in (None, 'n'):  # Zahlzelle: wie openpyxl als Zahl liefern (Punkt = Dezimalpunkt)
                    try:
                        wert = float(v.text)
                    except (TypeError, ValueError):
                        pass
            else:
                wert = None
            werte[spalte - 1] = wert
        nr = int(row.get('r')) - 1
        while len(zeilen) < nr:
            zeilen.append([])
        zeilen.append([werte.get(i) for i in range(max(werte) + 1)] if werte else [])
    return zeilen


# ---------------------------------------------------------------- Hilfen
def text(wert):
    if wert is None:
        return ''
    if isinstance(wert, float) and wert.is_integer():
        wert = int(wert)
    return re.sub(r'\s+', ' ', str(wert)).strip()


def zahl(wert):
    """„1.000,000“ -> 1000.0; None, wenn nicht lesbar."""
    if wert is None or wert == '':
        return None
    if isinstance(wert, (int, float)):
        return float(wert)
    t = str(wert).strip().replace(' ', '')
    if not re.fullmatch(r'-?\d{1,3}(\.\d{3})*(,\d+)?|-?\d+(,\d+)?|-?\d+\.\d+', t):
        return None
    if ',' in t:
        t = t.replace('.', '').replace(',', '.')
    elif re.fullmatch(r'-?\d{1,3}(\.\d{3})+', t):
        return None  # „1.000“ ohne Komma: Tausend oder Eins? Nicht raten.
    return float(t)


def zahl_text(x):
    """Zahl für Berichte: 6.0 -> „6“, 5.5 -> „5,5“."""
    if x is None:
        return ''
    s = ('%.3f' % x).rstrip('0').rstrip('.')
    return s.replace('.', ',')


def einheit_normal(roh):
    t = text(roh)
    if not t:
        return ''
    return EINHEIT_NORMAL.get(t.lower(), None)


def lieferant_teilen(roh):
    t = text(roh)
    m = re.match(r'^(\d+)\s+(.+)$', t)
    return (m.group(2), m.group(1)) if m else (t, '')


# ---------------------------------------------------------------- Regeln
def dienstleistung(e_roh, kurztext):
    """Grund, falls der Artikel eine Dienstleistung/ein Platzhalter ist, sonst ''."""
    e = text(e_roh).lower()
    if e in DIENST_EINHEITEN:
        return 'Einheit %s' % text(e_roh)
    for muster, grund in DIENST_TEXT:
        if muster.search(kurztext):
            return grund
    if e == 'einh.' and re.search(r'stunde|service|leistung', kurztext, re.I):
        return 'Einheit Einh. (Leistung)'
    return ''


def zaehlregel(e_roh, ve_roh, inhalt_roh, kurztext):
    """Liefert (einheit, ve, inhalt, zaehleinheit, zaehlinhalt, loseeinheit, loseinhalt, hinweise[]).

    loseeinheit/loseinhalt sind nur bei Pack mit bekannter Stückzahl gesetzt (sonst '' / None)."""
    hinweise = []
    e_text, ve_text = text(e_roh), text(ve_roh)
    e = einheit_normal(e_roh)
    if e is None:
        hinweise.append('Mengeneinheit „%s“ unklar – Einheit wird beim Zählen gewählt' % e_text)
        e = ''
    elif not e:
        hinweise.append('Mengeneinheit fehlt – Einheit wird beim Zählen gewählt')
    if e_text.lower() == 'lfdm':
        hinweise.append('lfdm (als m gezählt)')
    if e == 'PAA':
        hinweise.append('Einheit PAA (vermutlich Paar)')
    v = einheit_normal(ve_roh)
    ve_unbekannt = v is None
    if ve_unbekannt:
        v = ve_text
    i = zahl(inhalt_roh)

    z, zi = e, 1.0
    n_ve = None  # Stück je Pack laut Verpackung „Pack“
    if not e:
        return e, v, i, '', 1.0, '', None, hinweise
    if i is None:
        hinweise.append('Inhalt je VE „%s“ nicht lesbar' % text(inhalt_roh))
    elif not v:
        if i != 1:
            hinweise.append('Inhalt %s ohne Verpackungseinheit – in %s zählen' % (zahl_text(i), e))
    elif e == 'm' and v in ('m', 'Stück') and i > 1:
        # Meterware im Gebinde: Stab bzw. Rolle zählen, die App rechnet in m um
        if i <= STAB_BIS_M:
            z, zi = 'Stab', i
        elif i >= ROLLE_AB_M:
            z, zi = 'Rolle', i
        else:
            hinweise.append('Meterware je %s m: weder Stab (bis 7,5 m) noch Rolle (ab 20 m) – in m zählen' % zahl_text(i))
    elif e == 'Pack' and v == 'Pack' and i > 1:
        if i == int(i):
            n_ve = int(i)
        else:
            hinweise.append('Pack mit Inhalt %s ist keine ganze Stückzahl – volle Packs zählen' % zahl_text(i))
    elif v == e:
        if i != 1:
            hinweise.append('Verpackung = Mengeneinheit (%s), aber Inhalt %s – unklar, in %s zählen' % (e, zahl_text(i), e))
    elif i <= 0:
        hinweise.append('Verpackung %s mit Inhalt 0 – in %s zählen' % (v, e))
    elif i == 1:
        hinweise.append('Verpackung %s weicht ab, Inhalt 1 – in %s zählen' % (v, e))
    elif ve_unbekannt or v not in GEBINDE:
        hinweise.append('Verpackungseinheit „%s“ à %s unplausibel (Ablesefehler?) – in %s zählen' % (ve_text, zahl_text(i), e))
    elif e not in BASIS:
        hinweise.append('Mengeneinheit %s mit Verpackung %s à %s unklar – in %s zählen' % (e, v, zahl_text(i), e))
    elif v in NUR_FUER_MASS and e not in MASS:
        hinweise.append('%s je %s %s unplausibel – in %s zählen' % (v, zahl_text(i), e, e))
    elif e not in MASS and i != int(i):
        hinweise.append('Inhalt %s %s ist keine ganze Zahl – in %s zählen' % (zahl_text(i), e, e))
    else:
        z, zi = v, i

    le, lj = '', None
    m = PACK_IM_TEXT.search(kurztext)
    n_text = int(m.group(1)) if m else None
    e_text = LOSE_AUS_TEXT.get(m.group(2).lower()) if m else None
    if e == 'Pack' and z == e:
        # Pack mit bekannter Stückzahl: volle Packs + lose Stück, die App rechnet in Pack um
        if n_ve and n_text and n_text > 1 and n_text != n_ve:
            hinweise.append('Widerspruch: Kurztext nennt 1 Pack = %d %s, Verpackung Pack je %d – nur volle Packs zählen'
                            % (n_text, m.group(2), n_ve))
        elif n_text and n_text > 1 and not e_text:
            hinweise.append('laut Kurztext 1 Pack = %d %s – gezählt werden volle Packungen' % (n_text, m.group(2)))
        elif n_text and n_text > 1:
            le, lj = e_text, n_text
        elif n_ve:
            le, lj = 'Stück', n_ve
    elif m:
        if z != e and e == 'Stück' and zi != n_text:
            hinweise.append('Kurztext nennt 1 Pack = %d, Inhalt je VE ist %s – bitte prüfen' % (n_text, zahl_text(zi)))
        elif z == e and e == 'Stück' and n_text > 1:
            hinweise.append('Kurztext nennt 1 Pack = %d %s – gezählt wird in Stück' % (n_text, m.group(2)))
    return e, v, i, z, zi, le, lj, hinweise


# ---------------------------------------------------------------- Umwandeln
def umwandeln(zeilen):
    kopf = [text(k) for k in zeilen[0]]
    index = {}
    for schluessel, name in SPALTEN.items():
        if name in kopf:
            index[schluessel] = kopf.index(name)
    fehlend = [SPALTEN[k] for k in PFLICHT if k not in index]
    if fehlend:
        sys.exit('Fehler: Spalten fehlen im Blatt „Artikelliste“: ' + ', '.join(fehlend))

    def feld(z, k):
        i = index.get(k)
        return z[i] if i is not None and i < len(z) else None

    artikel, entfernt, leer = [], [], 0
    for nr, z in enumerate(zeilen[1:], start=2):
        nummer = text(feld(z, 'nummer'))
        if not nummer:
            if any(text(x) for x in z):
                leer += 1
            continue
        kurztext = text(feld(z, 'kurztext'))
        lieferant, lieferant_nr = lieferant_teilen(feld(z, 'lieferant'))
        grund = dienstleistung(feld(z, 'einheit'), kurztext)
        if grund:
            entfernt.append({'nummer': nummer, 'lieferant': text(feld(z, 'lieferant')), 'kurztext': kurztext,
                             'einheit': text(feld(z, 'einheit')), 'grund': grund, 'zeile': nr})
            continue
        e, v, i, ze, zi, le, lj, hinweise = zaehlregel(feld(z, 'einheit'), feld(z, 've'), feld(z, 'inhalt'), kurztext)
        a = {
            'nummer': nummer,
            'kurztext': kurztext,
            'lieferant': lieferant,
            'lieferantNr': lieferant_nr,
            'einheit': e,
            'einheitOriginal': text(feld(z, 'einheit')),
            've': v,
            'veOriginal': text(feld(z, 've')),
            'inhalt': i,
            'bestellnummer': text(feld(z, 'bestellnummer')),
            'ean': text(feld(z, 'ean')),
            'warengruppe': text(feld(z, 'warengruppe')),
            'zaehleinheit': ze,
            'zaehlinhalt': zi,
            'loseeinheit': le,
            'loseinhalt': lj,
            'hinweis': '; '.join(hinweise),
            '_zeile': nr,
        }
        artikel.append(a)
    return artikel, entfernt, leer


def json_schreiben(pfad, artikel, stand, quelle):
    daten = {
        'format': FORMAT,
        'version': FORMAT_VERSION,
        'stand': stand,
        'erzeugt': datetime.datetime.now().replace(microsecond=0).isoformat(),
        'quelle': quelle,
        'anzahl': len(artikel),
        'felder': FELDER,
        'artikel': [[a[f] if a[f] is not None else '' for f in FELDER] for a in artikel],
    }
    # Zahlen ohne überflüssige Nachkommastellen
    for zeile in daten['artikel']:
        for k in (FELDER.index('inhalt'), FELDER.index('zaehlinhalt'), FELDER.index('loseinhalt')):
            if isinstance(zeile[k], float) and zeile[k].is_integer():
                zeile[k] = int(zeile[k])
    with open(pfad, 'w', encoding='utf-8', newline='\n') as f:
        json.dump(daten, f, ensure_ascii=False, separators=(',', ':'))
        f.write('\n')


def csv_feld(s):
    s = str(s)
    if re.match(r'^[=+\-@\t\r]', s):
        s = "'" + s
    return '"' + s.replace('"', '""') + '"'


def csv_nummer(s):
    return '"=""' + str(s).replace('"', '""""') + '"""' if s else ''


def entfernte_schreiben(pfad, entfernt):
    zeilen = ['Nummer;Lieferant;Kurztext;Mengeneinheit;Grund']
    for x in entfernt:
        zeilen.append(';'.join([csv_nummer(x['nummer']), csv_feld(x['lieferant']), csv_feld(x['kurztext']),
                                csv_feld(x['einheit']), csv_feld(x['grund'])]))
    with open(pfad, 'w', encoding='utf-8', newline='') as f:
        f.write('\ufeff' + '\r\n'.join(zeilen) + '\r\n')


def md(s):
    return str(s).replace('|', '\\|').replace('\n', ' ')


def bericht_schreiben(pfad, artikel, entfernt, leer, stand, quelle, gesamt):
    from collections import Counter, defaultdict
    L = []
    L.append('# Prüfbericht Artikelliste (Stand %s)' % stand)
    L.append('')
    L.append('Quelle: `%s` · erzeugt %s' % (quelle, datetime.date.today().isoformat()))
    L.append('')
    mit_hinweis = [a for a in artikel if a['hinweis']]
    ve_zaehlung = [a for a in artikel if a['zaehleinheit'] and a['zaehleinheit'] != a['einheit']]
    L.append('## Anzahlen')
    L.append('')
    L.append('| | Anzahl |')
    L.append('|---|---:|')
    L.append('| Zeilen in der Liste | %d |' % gesamt)
    L.append('| in die App übernommen | %d |' % len(artikel))
    L.append('| entfernt (Dienstleistung/Platzhalter) | %d |' % len(entfernt))
    if leer:
        L.append('| übersprungen (ohne Nummer) | %d |' % leer)
    L.append('| davon in Lagerverpackung gezählt (App rechnet um) | %d |' % len(ve_zaehlung))
    L.append('| davon Pack + lose Stück (App rechnet in Pack um) | %d |' % sum(1 for a in artikel if a['loseeinheit']))
    L.append('| mit Hinweis (bitte prüfen) | %d |' % len(mit_hinweis))
    L.append('| ohne Einheit (wird beim Zählen gewählt) | %d |' % sum(1 for a in artikel if not a['zaehleinheit']))
    L.append('| mit Bestellnummer | %d |' % sum(1 for a in artikel if a['bestellnummer']))
    L.append('| mit EAN | %d |' % sum(1 for a in artikel if a['ean']))
    L.append('')
    L.append('Preise, Lohn und Zeit sind **nicht** in der Importdatei.')
    L.append('')

    L.append('## Zähleinheiten (so wird in der App gezählt)')
    L.append('')
    L.append('Meterware im Gebinde (Einheit m, Verpackung m oder Stück, Inhalt > 1) wird bis 7,5 m als Stab, ab 20 m als '
             'Rolle gezählt; dazwischen in m mit Hinweis. Pack mit bekannter Stückzahl (Verpackung Pack je N oder Kurztext '
             '„1 Pack = N Stück“) wird als volle Packs + lose Stück gezählt; widersprechen sich beide Angaben, nur volle Packs.')
    L.append('')
    L.append('| Zählen in | Umrechnung | Artikel |')
    L.append('|---|---|---:|')
    zv = Counter()
    for a in artikel:
        if not a['zaehleinheit']:
            zv[('(Einheit wählen)', '')] += 1
        elif a['loseeinheit']:
            le = 'Paar' if a['loseeinheit'] == 'PAA' else a['loseeinheit']
            zv[(a['zaehleinheit'], '+ lose %s (1 %s = %d %s)' % (le, a['einheit'], a['loseinhalt'], le))] += 1
        elif a['zaehleinheit'] == a['einheit']:
            zv[(a['zaehleinheit'] + (' (Paar)' if a['zaehleinheit'] == 'PAA' else ''), '')] += 1
        else:
            zv[(a['zaehleinheit'], 'je %s %s' % (zahl_text(a['zaehlinhalt']), a['einheit']))] += 1
    for (z, u), n in sorted(zv.items(), key=lambda x: (-x[1], x[0])):
        L.append('| %s | %s | %d |' % (md(z), md(u), n))
    L.append('')

    L.append('## Mengeneinheiten (normalisiert)')
    L.append('')
    L.append('| SmartHandwerk | App | Artikel |')
    L.append('|---|---|---:|')
    me = Counter((a['einheitOriginal'] or '(leer)', a['einheit'] or '(wählen)') for a in artikel)
    for (o, n), c in sorted(me.items(), key=lambda x: -x[1]):
        L.append('| %s | %s | %d |' % (md(o), md(n), c))
    L.append('')

    L.append('## Entfernte Artikel (%d)' % len(entfernt))
    L.append('')
    L.append('Auch als `entfernte_artikel_%s.csv`. Regel: Einheit Std./km, oder Kurztext ist erkennbar eine Leistung '
             '(Wartung, Prüfung, Fahrt, Pauschale, Arbeitszeit, Demontage/Entsorgung) bzw. ein Platzhalter. '
             'Teile mit „Montage…“ im Namen (Montageplatte, Montagesockel …) bleiben drin.' % stand)
    L.append('')
    L.append('| Nummer | Lieferant | Kurztext | Einheit | Grund |')
    L.append('|---|---|---|---|---|')
    for x in entfernt:
        L.append('| %s | %s | %s | %s | %s |' % (md(x['nummer']), md(x['lieferant']), md(x['kurztext']), md(x['einheit']), md(x['grund'])))
    L.append('')

    nummern = defaultdict(list)
    for a in artikel:
        nummern[a['nummer'].lower()].append(a)
    doppelt = {k: v for k, v in nummern.items() if len(v) > 1}
    L.append('## Doppelte Nummern (%d)' % len(doppelt))
    L.append('')
    L.append('Gleiche Nummer bei verschiedenen Lieferanten. Die App zeigt beim Erfassen eine Auswahl.')
    L.append('')
    L.append('| Nummer | Lieferant | Kurztext |')
    L.append('|---|---|---|')
    for k in sorted(doppelt):
        for a in doppelt[k]:
            L.append('| %s | %s | %s |' % (md(a['nummer']), md(a['lieferant']), md(a['kurztext'])))
    L.append('')

    gruppen = Counter()
    for a in mit_hinweis:
        for h in a['hinweis'].split('; '):
            gruppen[re.sub(r'„[^“]*“|\d+(,\d+)?', '…', h)] += 1
    L.append('## Artikel mit Hinweis (%d)' % len(mit_hinweis))
    L.append('')
    L.append('Unplausible Kombinationen werden nicht geraten: gezählt wird dann in der SmartHandwerk-Einheit, '
             'der Hinweis steht in der App und im Export. Werte aus „Sonstiges“ wurden am Bildschirm abgelesen – '
             'Ablesefehler sind möglich.')
    L.append('')
    L.append('| Art des Hinweises | Anzahl |')
    L.append('|---|---:|')
    for g, n in gruppen.most_common():
        L.append('| %s | %d |' % (md(g), n))
    L.append('')
    L.append('| Nummer | Lieferant | Kurztext | ME | VE | Inhalt | Hinweis |')
    L.append('|---|---|---|---|---|---:|---|')
    for a in mit_hinweis:
        L.append('| %s | %s | %s | %s | %s | %s | %s |' % (
            md(a['nummer']), md(a['lieferant']), md(a['kurztext']), md(a['einheitOriginal']), md(a['veOriginal']),
            zahl_text(a['inhalt']), md(a['hinweis'])))
    L.append('')
    with open(pfad, 'w', encoding='utf-8', newline='\n') as f:
        f.write('\n'.join(L))


def main():
    p = argparse.ArgumentParser(description='SmartHandwerk-Artikelliste (xlsx) -> Importdatei für die Inventur-App')
    p.add_argument('xlsx')
    p.add_argument('-o', '--ausgabe', help='Ausgabeordner (Standard: Ordner der xlsx-Datei)')
    p.add_argument('--stand', help='Stand der Liste JJJJ-MM-TT (Standard: Datum im Dateinamen, sonst heute)')
    p.add_argument('--blatt', default='Artikelliste')
    a = p.parse_args()

    stand = a.stand
    if not stand:
        m = re.search(r'(\d{4}-\d{2}-\d{2})', os.path.basename(a.xlsx))
        stand = m.group(1) if m else datetime.date.today().isoformat()
    try:
        datetime.date.fromisoformat(stand)
    except ValueError:
        sys.exit('Fehler: --stand muss JJJJ-MM-TT sein')
    ziel = a.ausgabe or os.path.dirname(os.path.abspath(a.xlsx))
    os.makedirs(ziel, exist_ok=True)

    zeilen = xlsx_lesen(a.xlsx, a.blatt)
    if not zeilen:
        sys.exit('Fehler: Blatt ist leer')
    gesamt = sum(1 for z in zeilen[1:] if any(text(x) for x in z))
    artikel, entfernt, leer = umwandeln(zeilen)
    quelle = os.path.basename(a.xlsx)

    pj = os.path.join(ziel, 'artikelliste_%s.json' % stand)
    pb = os.path.join(ziel, 'pruefbericht_%s.md' % stand)
    pe = os.path.join(ziel, 'entfernte_artikel_%s.csv' % stand)
    json_schreiben(pj, artikel, stand, quelle)
    bericht_schreiben(pb, artikel, entfernt, leer, stand, quelle, gesamt)
    entfernte_schreiben(pe, entfernt)
    print('Artikel übernommen: %d · entfernt: %d · mit Hinweis: %d' % (
        len(artikel), len(entfernt), sum(1 for x in artikel if x['hinweis'])))
    print(pj)
    print(pb)
    print(pe)


if __name__ == '__main__':
    main()
