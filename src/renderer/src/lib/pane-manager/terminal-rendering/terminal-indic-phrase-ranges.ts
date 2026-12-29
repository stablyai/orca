// Join whole Indic phrases so the browser shapes them as on a web page; the WebGL atlas fits each to its wcwidth cells.

const INDIC_SCAN_FLOOR = 0x0900
const INDIC_SCAN_CEILING = 0x0dff

// A mark with no letter before it keeps its own cell, so a word starts at a letter.
const WORD = '(?=\\p{L})[\\u0900-\\u0DFF][\\u0900-\\u0DFF\\p{M}\\u200C\\u200D]*'
const PUNCTUATION = ',.!?;:\'"()\\u2013\\u2014\\u2018\\u2019\\u201C\\u201D\\u0964\\u0965-'
// Why: two or more spaces usually align columns, so they end a phrase and keep later words in their cells.
const BETWEEN = `(?:[${PUNCTUATION}]| (?! ))+`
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
      const space = text.lastIndexOf(' ', start + MAX_RANGE_LENGTH)
      const cut = space > start ? space : lastClusterBoundary(text, start, end)
      if (cut <= start) {
        break
      }
      if (cut - start > 1) {
        ranges.push([start, cut])
      }
      start = cut === space ? cut + 1 : cut
    }
    if (end - start > 1) {
      ranges.push([start, end])
    }
  }
  return ranges
}

let graphemes: Intl.Segmenter | null | undefined

// A word with no space is cut between clusters, never inside a conjunct or before a mark.
function lastClusterBoundary(text: string, start: number, end: number): number {
  if (graphemes === undefined) {
    graphemes =
      typeof Intl.Segmenter === 'function'
        ? new Intl.Segmenter('en', { granularity: 'grapheme' })
        : null
  }
  let cut = start
  if (graphemes) {
    for (const { index } of graphemes.segment(text.slice(start, end))) {
      if (index > MAX_RANGE_LENGTH) {
        break
      }
      cut = start + index
    }
  }
  return cut
}
