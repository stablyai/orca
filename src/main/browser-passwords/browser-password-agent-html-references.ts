/**
 * The HTML references the reply scrub matches a filled password's characters in, besides the
 * decimal and hex number of each character's own code point.
 */

// HTML named references for ASCII punctuation, tab and newline (plus `&nbsp;`, which a page may
// write for a space), then Latin-1 in code point order from U+00A0, then the other names some
// Latin-1 characters have.
export const HTML_NAMED_REFERENCES: Record<string, string[]> = {
  '\t': ['Tab'],
  '\n': ['NewLine'],
  ' ': ['nbsp'],
  '!': ['excl'],
  '"': ['quot'],
  '#': ['num'],
  $: ['dollar'],
  '%': ['percnt'],
  '&': ['amp'],
  "'": ['apos'],
  '(': ['lpar'],
  ')': ['rpar'],
  '*': ['ast', 'midast'],
  '+': ['plus'],
  ',': ['comma'],
  '.': ['period'],
  '/': ['sol'],
  ':': ['colon'],
  ';': ['semi'],
  '<': ['lt'],
  '=': ['equals'],
  '>': ['gt'],
  '?': ['quest'],
  '@': ['commat'],
  '[': ['lsqb', 'lbrack'],
  '\\': ['bsol'],
  ']': ['rsqb', 'rbrack'],
  '^': ['Hat'],
  _: ['lowbar', 'UnderBar'],
  '`': ['grave', 'DiacriticalGrave'],
  '{': ['lcub', 'lbrace'],
  '|': ['verbar', 'vert', 'VerticalLine'],
  '}': ['rcub', 'rbrace']
}
const LATIN1_NAMES = (
  'nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn ' +
  'sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave ' +
  'Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ' +
  'ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN ' +
  'szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave ' +
  'iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ' +
  'ucirc uuml yacute thorn yuml'
).split(' ')
LATIN1_NAMES.forEach((name, i) => {
  HTML_NAMED_REFERENCES[String.fromCharCode(0xa0 + i)] = [name]
})
const LATIN1_OTHER_NAMES: Record<string, string[]> = {
  '\u00a0': ['NonBreakingSpace'],
  '\u00a8': ['Dot', 'die', 'DoubleDot'],
  '\u00a9': ['COPY'],
  '\u00ae': ['circledR'],
  '\u00af': ['strns'],
  '\u00b1': ['pm', 'PlusMinus'],
  '\u00b4': ['DiacriticalAcute'],
  '\u00b7': ['centerdot'],
  '\u00b8': ['Cedilla'],
  '\u00bd': ['half'],
  '\u00c5': ['angst'],
  '\u00f7': ['div']
}
for (const [ch, names] of Object.entries(LATIN1_OTHER_NAMES)) {
  HTML_NAMED_REFERENCES[ch].push(...names)
}

// The C1 code points an HTML numeric reference stands for a Windows-1252 character with instead:
// `&#128;` reads as `€`, not U+0080.
const HTML_NUMERIC_REMAP: Record<number, number> = {
  0x80: 0x20ac,
  0x82: 0x201a,
  0x83: 0x0192,
  0x84: 0x201e,
  0x85: 0x2026,
  0x86: 0x2020,
  0x87: 0x2021,
  0x88: 0x02c6,
  0x89: 0x2030,
  0x8a: 0x0160,
  0x8b: 0x2039,
  0x8c: 0x0152,
  0x8e: 0x017d,
  0x91: 0x2018,
  0x92: 0x2019,
  0x93: 0x201c,
  0x94: 0x201d,
  0x95: 0x2022,
  0x96: 0x2013,
  0x97: 0x2014,
  0x98: 0x02dc,
  0x99: 0x2122,
  0x9a: 0x0161,
  0x9b: 0x203a,
  0x9c: 0x0153,
  0x9e: 0x017e,
  0x9f: 0x0178
}
export const HTML_NUMERIC_ALIASES = new Map<number, number>(
  Object.entries(HTML_NUMERIC_REMAP).map(([alias, codePoint]) => [codePoint, Number(alias)])
)
