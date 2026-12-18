// What a terminal leaves on screen after `\r` and `\b`: styled runs replayed onto a grid of display cells.
import type { AnsiSegment } from '@/components/editor/notebook/outputs/ipynb-ansi'

// East Asian wide and fullwidth ranges, plus emoji: two terminal columns.
const WIDE_RE =
  /^(?:\p{Extended_Pictographic}|[\u1100-\u115F\u2E80-\u303E\u3041-\u33FF\u3400-\u4DBF\u4E00-\u9FFF\uA000-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6\u{20000}-\u{3FFFD}])/u
// Grapheme clusters do not depend on the UI language.
const graphemes = new Intl.Segmenter('en', { granularity: 'grapheme' })

/** A grapheme and the run whose style it was written in; `null` is the right half of a wide grapheme. */
type Cell = { text: string; run: AnsiSegment } | null

/** Blanks the whole wide grapheme a write lands on part of, as a terminal does. */
function breakWide(cells: Cell[], column: number): void {
  const cell = cells[column]
  if (cell === null) {
    const head = cells[column - 1]
    if (head) {
      cells[column - 1] = { text: ' ', run: head.run }
    }
  } else if (cell && cells[column + 1] === null) {
    cells[column + 1] = { text: ' ', run: cell.run }
  }
}

function flushLine(cells: readonly Cell[], out: AnsiSegment[]): void {
  let current: { run: AnsiSegment; segment: AnsiSegment } | undefined
  for (const cell of cells) {
    if (!cell) {
      continue
    }
    // Neighbouring cells written from the same run join one segment again.
    if (current?.run === cell.run) {
      current.segment.text += cell.text
    } else {
      current = { run: cell.run, segment: { ...cell.run, text: cell.text } }
      out.push(current.segment)
    }
  }
}

/** `\r` moves to column 0 and `\b` one column left; later graphemes overwrite cells, the rest stay with their style. */
export function settleCarriageSegments(segments: readonly AnsiSegment[]): readonly AnsiSegment[] {
  if (!segments.some((segment) => /[\r\b]/.test(segment.text))) {
    return segments
  }
  const out: AnsiSegment[] = []
  let cells: Cell[] = []
  let column = 0
  // Graphemes are split over the whole text, so a combining mark after a style change stays on its base;
  // a cell takes the style of the run its first character came from.
  let runIndex = 0
  let runEnd = segments[0].text.length
  for (const { segment: grapheme, index } of graphemes.segment(
    segments.map((segment) => segment.text).join('')
  )) {
    while (index >= runEnd) {
      runIndex++
      runEnd += segments[runIndex].text.length
    }
    const run = segments[runIndex]
    if (grapheme === '\n' || grapheme === '\r\n') {
      flushLine(cells, out)
      out.push({ text: '\n' })
      cells = []
      column = 0
    } else if (grapheme === '\r') {
      column = 0
    } else if (grapheme === '\b') {
      column = Math.max(0, column - 1)
    } else {
      const width = WIDE_RE.test(grapheme) ? 2 : 1
      breakWide(cells, column)
      if (width === 2) {
        breakWide(cells, column + 1)
      }
      cells[column] = { text: grapheme, run }
      if (width === 2) {
        cells[column + 1] = null
      }
      column += width
    }
  }
  flushLine(cells, out)
  return out
}
