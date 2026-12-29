// xterm gives spacing vowel signs their own cells for wcwidth-compatible TUI alignment. Join a word's cells for browser shaping without changing that count; the WebGL atlas fits the word to them.

const INDIC_SCAN_FLOOR = 0x0900
const INDIC_SCAN_CEILING = 0x0dff

// A letter, then everything up to the next space, punctuation or other script. A mark with no letter before it keeps its own cell.
const INDIC_WORD = /(?=\p{L})[\u0900-\u0DFF][\u0900-\u0DFF\p{M}\u200C\u200D]+/gu

export function containsIndicScriptText(text: string): boolean {
  for (let index = 0; index < text.length; index++) {
    const unit = text.charCodeAt(index)
    if (unit >= INDIC_SCAN_FLOOR && unit <= INDIC_SCAN_CEILING) {
      return true
    }
  }
  return false
}

/** Character-joiner handler: [start, end) ranges of Indic words, never spanning a space so columns stay aligned. */
export function findIndicClusterRanges(text: string): [number, number][] {
  // Allocate fresh ranges because xterm merges other joiners’ results into them in place.
  const ranges: [number, number][] = []
  if (!containsIndicScriptText(text)) {
    return ranges
  }
  for (const match of text.matchAll(INDIC_WORD)) {
    ranges.push([match.index, match.index + match[0].length])
  }
  return ranges
}
