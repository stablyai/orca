// xterm gives spacing vowel signs their own cells for wcwidth-compatible TUI alignment. Join cluster cells for browser shaping without changing that count.

const INDIC_SCAN_FLOOR = 0x0900
const INDIC_SCAN_CEILING = 0x0dff
// Why: Thai/Lao SARA AM is a spacing letter in its own cell, but fonts draw its NIKHAHIT over the previous letter; shaped alone it lands on a dotted circle.
const THAI_SARA_AM = 0x0e33
const LAO_SARA_AM = 0x0eb3
const SARA_AMS = '\\u0E33\\u0EB3'

// Why: Tamil pulli (U+0BCD) is omitted because it renders as a visible dot, so Tamil never forms conjuncts.
const VIRAMAS = '\\u094D\\u09CD\\u0A4D\\u0ACD\\u0B4D\\u0C4D\\u0CCD\\u0D4D\\u0DCA'

// Base letter, then marks/joiners, or a letter that follows a virama (+ optional ZWJ) as a conjunct.
// Malayalam virama + ZWJ is a legacy chillu, which ends its cluster instead of joining the next letter.
// A Thai/Lao letter joins only through SARA AM, with nonspacing marks on either side.
const INDIC_CLUSTER = new RegExp(
  `(?=\\p{L})(?:[\\u0900-\\u0DFF](?:[\\p{M}\\u200C\\u200D]|(?<=[${VIRAMAS}]\\u200D?)(?<!\\u0D4D\\u200D)(?=\\p{L})[\\u0900-\\u0DFF])*|(?![${SARA_AMS}])[\\u0E00-\\u0EFF]\\p{Mn}*[${SARA_AMS}][\\p{Mn}${SARA_AMS}]*)`,
  'gu'
)
// Mn-only clusters (e.g. কু) already render in their single base cell.
const SPANS_MULTIPLE_CELLS = new RegExp(`\\p{Mc}|[${VIRAMAS}]\\u200D?\\p{L}|[${SARA_AMS}]`, 'u')

export function containsIndicScriptText(text: string): boolean {
  for (let index = 0; index < text.length; index++) {
    const unit = text.charCodeAt(index)
    if (
      unit >= INDIC_SCAN_FLOOR &&
      (unit <= INDIC_SCAN_CEILING || unit === THAI_SARA_AM || unit === LAO_SARA_AM)
    ) {
      return true
    }
  }
  return false
}

/** Character-joiner handler: [start, end) ranges of Indic clusters that occupy more than one cell. */
export function findIndicClusterRanges(text: string): [number, number][] {
  // Allocate fresh ranges because xterm merges other joiners’ results into them in place.
  const ranges: [number, number][] = []
  if (!containsIndicScriptText(text)) {
    return ranges
  }
  for (const match of text.matchAll(INDIC_CLUSTER)) {
    if (match[0].length > 1 && SPANS_MULTIPLE_CELLS.test(match[0])) {
      ranges.push([match.index, match.index + match[0].length])
    }
  }
  return ranges
}
