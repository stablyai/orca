// Join whole Indic phrases so the browser shapes them as on a web page; the WebGL atlas fits each to its wcwidth cells.

const INDIC_SCAN_FLOOR = 0x0900
const INDIC_SCAN_CEILING = 0x0dff

// A mark with no letter before it keeps its own cell, so a word starts at a letter.
const WORD = '(?=\\p{L})[\\u0900-\\u0DFF][\\u0900-\\u0DFF\\u200C\\u200D]*'
const BETWEEN = '[ ,.!?;:\'"()\\u2013\\u2014\\u2018\\u2019\\u201C\\u201D\\u0964\\u0965-]+'
const TRAILING = '[,.!?;:\'"()\\u2019\\u201D\\u0964\\u0965]*'
const INDIC_PHRASE = new RegExp(`${WORD}(?:${BETWEEN}${WORD})*${TRAILING}`, 'gu')

// Why: each joined range is one atlas glyph, so long phrases split at a space to keep glyphs small.
const MAX_RANGE_LENGTH = 48

export function containsIndicScriptText(text: string): boolean {
  for (let index = 0; index < text.length; index++) {
    const unit = text.charCodeAt(index)
    if (unit >= INDIC_SCAN_FLOOR && unit <= INDIC_SCAN_CEILING) {
      return true
    }
  }
  return false
}

/** Character-joiner handler: [start, end) ranges of Indic phrases longer than one code unit. */
export function findIndicPhraseRanges(text: string): [number, number][] {
  // Allocate fresh ranges because xterm merges other joiners’ results into them in place.
  const ranges: [number, number][] = []
  if (!containsIndicScriptText(text)) {
    return ranges
  }
  for (const match of text.matchAll(INDIC_PHRASE)) {
    let start = match.index
    const end = start + match[0].length
    while (end - start > MAX_RANGE_LENGTH) {
      const cut = text.lastIndexOf(' ', start + MAX_RANGE_LENGTH)
      if (cut <= start) {
        break
      }
      if (cut - start > 1) {
        ranges.push([start, cut])
      }
      start = cut + 1
    }
    if (end - start > 1) {
      ranges.push([start, end])
    }
  }
  return ranges
}
