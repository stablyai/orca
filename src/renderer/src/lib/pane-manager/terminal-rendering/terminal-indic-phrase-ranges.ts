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

// Why: each joined range is one atlas glyph, so long phrases split at a space, or else between
// clusters, to keep glyphs small. A single cluster longer than this stays whole, as cutting it would
// break its shape.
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
    let clusters: ClusterStarts | undefined
    while (end - start > MAX_RANGE_LENGTH) {
      const space = lastSpace(text, start, start + MAX_RANGE_LENGTH)
      if (space > start) {
        if (space - start > 1) {
          ranges.push([start, space])
        }
        start = space + 1
        continue
      }
      clusters ??= new ClusterStarts(match[0], match.index)
      const cut = clusters.cut(start, start + MAX_RANGE_LENGTH, end)
      if (cut <= start) {
        break
      }
      if (cut - start > 1) {
        ranges.push([start, cut])
      }
      // An oversized cluster can end right before a space, which starts no range.
      start = text.charCodeAt(cut) === 0x20 ? cut + 1 : cut
    }
    if (end - start > 1) {
      ranges.push([start, end])
    }
  }
  return ranges
}

// Searches only the window, so splitting a long phrase stays linear.
function lastSpace(text: string, start: number, limit: number): number {
  for (let index = limit; index > start; index--) {
    if (text.charCodeAt(index) === 0x20) {
      return index
    }
  }
  return -1
}

let graphemes: Intl.Segmenter | null | undefined

// Walks a phrase's cluster starts once, so a word with no space is cut between clusters, never
// inside a conjunct or before a mark.
class ClusterStarts {
  private readonly segments: Iterator<Intl.SegmentData> | undefined
  private readonly offset: number
  private next = -1

  constructor(phrase: string, offset: number) {
    this.offset = offset
    if (graphemes === undefined) {
      graphemes =
        typeof Intl.Segmenter === 'function'
          ? new Intl.Segmenter('en', { granularity: 'grapheme' })
          : null
    }
    this.segments = graphemes?.segment(phrase)[Symbol.iterator]()
  }

  // The last cluster start in (start, limit], or the end of an oversized cluster at start.
  cut(start: number, limit: number, end: number): number {
    if (!this.segments) {
      return start
    }
    let cut = start
    for (;;) {
      if (this.next <= start) {
        const segment = this.segments.next()
        this.next = segment.done ? end : this.offset + segment.value.index
        if (segment.done) {
          break
        }
        continue
      }
      if (this.next > limit) {
        break
      }
      cut = this.next
      this.next = -1
    }
    return cut > start ? cut : this.next
  }
}
