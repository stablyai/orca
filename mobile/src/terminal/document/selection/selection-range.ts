import { getLineText } from '../viewport/cell-geometry'
import type { TerminalDocumentScope, TerminalDocumentSelection } from '../document-scope'
import type { TerminalDocumentBuffer, TerminalDocumentLine } from '../document-terminal-shape'
import { isTerminalWordSeparator } from '#shared/terminal/input/terminal-word-separator'

// Match xterm double-click: a space grows over spaces, anything else over non-separators.
// Unwritten cells always separate words in xterm, even when the setting leaves out space.
function joinsPressedWord(pressed: string, text: string, separators: string, blank = false) {
  return pressed === ' ' ? text === ' ' : !blank && !isTerminalWordSeparator(text, separators)
}

type SelectionUnit = { text: string; start: number; end: number; blank?: boolean }

// One segmenter for every row a wrapped word spans; building one per row doubles a long walk.
let graphemeSegmenter: Intl.Segmenter | null = null

type SelectionCell = SelectionUnit & { row: number }
type SelectionSpan = SelectionUnit & { row: number; endRow: number }

function cellsOf(line: TerminalDocumentLine, cols: number, row: number): SelectionCell[] | null {
  const cells: SelectionCell[] = []
  for (let col = 0; col < Math.min(cols, line.length);) {
    const cell = line.getCell?.(col)
    if (!cell?.getChars || !cell.getWidth) {
      return null
    }
    const width = cell.getWidth()
    if (width <= 0) {
      col++
      continue
    }
    const chars = cell.getChars()
    cells.push({ text: chars || ' ', start: col, end: col + width - 1, blank: !chars, row })
    col += width
  }
  return cells
}

// Groups cells into graphemes. A grapheme may continue onto the next wrapped row, so `row` and
// `endRow` can differ.
function segmentCells(cells: SelectionCell[]): SelectionSpan[] {
  const span = (cell: SelectionCell): SelectionSpan => ({
    ...cell,
    row: cell.row,
    endRow: cell.row
  })
  if (typeof Intl.Segmenter !== 'function') {
    return cells.map(span)
  }
  // A grapheme can occupy several xterm cells; UTF-16 length is never its cell width.
  const columns = cells.flatMap((cell) => Array.from({ length: cell.text.length }, () => cell))
  const text = cells.map((cell) => cell.text).join('')
  return Array.from(
    (graphemeSegmenter ??= new Intl.Segmenter(undefined, { granularity: 'grapheme' })).segment(
      text
    ),
    (part) => {
      const first = columns[part.index]
      const last = columns[part.index + part.segment.length - 1]
      return {
        text: part.segment,
        start: first.start,
        end: last.end,
        blank: first.blank,
        row: first.row,
        endRow: last.row
      }
    }
  )
}

function selectionUnits(line: TerminalDocumentLine, cols: number): SelectionUnit[] | null {
  const cells = cellsOf(line, cols, 0)
  return cells && segmentCells(cells)
}

function wordCellRange(
  buffer: TerminalDocumentBuffer | undefined,
  col: number,
  row: number,
  cols: number,
  separators: string
): TerminalSelectionRange | null {
  const unitsOf = (lineRow: number) => {
    const line = buffer?.getLine(lineRow)
    const lineUnits = line && selectionUnits(line, cols)
    const last = lineUnits?.at(-1)
    const next = buffer && lineRow + 1 < buffer.length ? buffer.getLine(lineRow + 1) : undefined
    // A wide character that did not fit wraps and leaves the last cell empty; that gap is not a word break.
    const wrapGap = last?.blank && next?.isWrapped && next.getCell?.(0)?.getWidth?.() === 2
    const pressedGap = lineRow === row && last?.start === col
    return wrapGap && !pressedGap ? lineUnits?.slice(0, -1) : lineUnits
  }
  const units = unitsOf(row)
  const index = units?.findIndex((unit) => unit.start <= col && col <= unit.end) ?? -1
  if (!units || index < 0) {
    return null
  }
  const pressed = units[index].text
  let start = index
  let end = index
  const joins = (unit: SelectionUnit) =>
    joinsPressedWord(pressed, unit.text, separators, unit.blank)
  while (start > 0 && joins(units[start - 1])) {
    start--
  }
  while (end + 1 < units.length && joins(units[end + 1])) {
    end++
  }
  const range = {
    start: { col: units[start].start, row },
    end: { col: units[end].end, row }
  }
  if (!buffer || pressed === ' ') {
    return range
  }
  // As in xterm, a word that reaches the row's edge goes on over the wrapped rows. getLine wraps
  // around on a full buffer, so stay inside the kept rows.
  while (start === 0 && range.start.row > 0 && buffer.getLine(range.start.row)?.isWrapped) {
    const above = unitsOf(range.start.row - 1)
    const aboveLast = above?.at(-1)
    if (!above || !aboveLast || !joins(aboveLast)) {
      break
    }
    start = above.length - 1
    while (start > 0 && joins(above[start - 1])) {
      start--
    }
    range.start = { col: above[start].start, row: range.start.row - 1 }
  }
  let atRowEnd = end === units.length - 1
  while (
    atRowEnd &&
    range.end.row + 1 < buffer.length &&
    buffer.getLine(range.end.row + 1)?.isWrapped
  ) {
    const below = unitsOf(range.end.row + 1)
    if (!below?.length || !joins(below[0])) {
      break
    }
    end = 0
    while (end + 1 < below.length && joins(below[end + 1])) {
      end++
    }
    atRowEnd = end === below.length - 1
    range.end = { col: below[end].end, row: range.end.row + 1 }
  }
  return range
}

export type TerminalSelectionRange = {
  start: TerminalDocumentSelection['anchor']
  end: TerminalDocumentSelection['anchor']
}

export function seedWordSelection(
  scope: TerminalDocumentScope,
  col: number,
  absRow: number,
  gesture: 'long-press' | 'double-tap' = 'long-press'
) {
  const separators = scope.wordSeparator
  const cells =
    (gesture === 'double-tap' ? doubleTapRange(scope, col, absRow) : null) ??
    wordCellRange(scope.term?.buffer.active, col, absRow, scope.term?.cols ?? 0, separators)
  if (cells) {
    scope.sel = {
      anchor: cells.start,
      focus: cells.end,
      activeHandle: null
    }
    applyXtermSelection(scope)
    return
  }
  // Small host/test seams can expose text only; keep their existing ASCII behavior.
  const line = getLineText(scope, absRow)
  if (!line) {
    scope.sel = {
      anchor: { col, row: absRow },
      focus: { col, row: absRow },
      activeHandle: null
    }
    applyXtermSelection(scope)
    return
  }
  let s = col
  let e = col
  if (col >= 0 && col < line.length) {
    while (s > 0 && joinsPressedWord(line[col], line[s - 1], separators)) {
      s--
    }
    while (e < line.length - 1 && joinsPressedWord(line[col], line[e + 1], separators)) {
      e++
    }
  }
  scope.sel = {
    anchor: { col: s, row: absRow },
    focus: { col: e, row: absRow },
    activeHandle: null
  }
  applyXtermSelection(scope)
}

export function isStartFirst(
  a: TerminalDocumentSelection['anchor'],
  b: TerminalDocumentSelection['anchor']
) {
  if (a.row !== b.row) {
    return a.row < b.row
  }
  return a.col <= b.col
}

// A handle can land on any cell of a grapheme that spans several cells: a wide character's
// tail, or a flag made of two regional indicators. Snap it to that grapheme's first or last
// cell, so copying takes the whole character. Past `cols`, rows can hold stale cells.
// A flag split across a soft wrap is one grapheme on two rows, so the cells of nearby connected
// wrapped rows are segmented together. The walk is capped at WRAP_WINDOW rows each way: a long
// wrapped message can span thousands of rows, and this runs on every handle move.
const WRAP_WINDOW = 2

function nearbyGraphemes(
  buffer: TerminalDocumentBuffer,
  cols: number,
  row: number,
  omitWrapGap = false
) {
  let top = row
  for (let i = 0; i < WRAP_WINDOW && top > 0 && buffer.getLine(top)?.isWrapped; i++) {
    top--
  }
  let bottom = row
  for (
    let i = 0;
    i < WRAP_WINDOW && bottom + 1 < buffer.length && buffer.getLine(bottom + 1)?.isWrapped;
    i++
  ) {
    bottom++
  }
  const cells: SelectionCell[] = []
  for (let r = top; r <= bottom; r++) {
    const line = buffer.getLine(r)
    const rowCells = line ? cellsOf(line, cols, r) : null
    if (!rowCells) {
      return []
    }
    // Omit padding before a wide character that wrapped to the next row.
    if (
      omitWrapGap &&
      r < bottom &&
      rowCells.at(-1)?.blank &&
      buffer
        .getLine(r + 1)
        ?.getCell?.(0)
        ?.getWidth?.() === 2
    ) {
      rowCells.pop()
    }
    cells.push(...rowCells)
  }
  return segmentCells(cells)
}

function containsCell(col: number, row: number) {
  return (u: SelectionSpan) =>
    (u.row < row || (u.row === row && u.start <= col)) &&
    (u.endRow > row || (u.endRow === row && col <= u.end))
}

let wordSegmenter: Intl.Segmenter | undefined

function doubleTapRange(scope: TerminalDocumentScope, col: number, row: number) {
  const term = scope.term
  if (!term) {
    return null
  }
  const units = nearbyGraphemes(term.buffer.active, term.cols, row, true)
  const hit = units.findIndex(containsCell(col, row))
  if (hit === -1) {
    return null
  }

  const han = /^\p{Script=Han}/u
  const chinese = han.test(units[hit].text)
  const joins = ({ text }: SelectionSpan) =>
    !isTerminalWordSeparator(text, scope.wordSeparator) &&
    (chinese ? han.test(text) : !han.test(text) && /^[$\p{ID_Continue}]+$/u.test(text))
  let start = hit
  let end = hit
  if (joins(units[hit])) {
    while (start > 0 && joins(units[start - 1])) {
      start--
    }
    while (end + 1 < units.length && joins(units[end + 1])) {
      end++
    }
  }
  if (chinese && typeof Intl.Segmenter === 'function') {
    // Segmenter indexes UTF-16 code units, not terminal columns or graphemes.
    const run = units.slice(start, end + 1)
    const indices = run.flatMap((unit, i) =>
      Array.from({ length: unit.text.length }, () => start + i)
    )
    const words = (wordSegmenter ??= new Intl.Segmenter('zh', { granularity: 'word' }))
    const word = words.segment(run.map((u) => u.text).join('')).containing(indices.indexOf(hit))
    if (word) {
      start = indices[word.index]
      end = indices[word.index + word.segment.length - 1]
    }
  }
  return {
    start: { col: units[start].start, row: units[start].row },
    end: { col: units[end].end, row: units[end].endRow }
  }
}

function snapToGraphemeEdge(
  scope: TerminalDocumentScope,
  col: number,
  row: number,
  edge: 'start' | 'end'
): { row: number; col: number } {
  const term = scope.term
  const buffer = term?.buffer.active
  if (!term || !buffer || col < 0 || col >= term.cols) {
    return { row, col }
  }
  const unit = nearbyGraphemes(buffer, term.cols, row).find(containsCell(col, row))
  if (!unit) {
    return { row, col }
  }
  // A shrunk alternate screen can cut a wide character at the last column.
  return edge === 'start'
    ? { row: unit.row, col: unit.start }
    : { row: unit.endRow, col: Math.min(unit.end, term.cols - 1) }
}

export function selRange(scope: TerminalDocumentScope): TerminalSelectionRange | null {
  if (!scope.sel) {
    return null
  }
  const { anchor, focus } = scope.sel
  const [start, end] = isStartFirst(anchor, focus) ? [anchor, focus] : [focus, anchor]
  const snappedStart = snapToGraphemeEdge(scope, start.col, start.row, 'start')
  const snappedEnd = snapToGraphemeEdge(scope, end.col, end.row, 'end')
  return {
    start: { ...start, row: snappedStart.row, col: snappedStart.col },
    end: { ...end, row: snappedEnd.row, col: snappedEnd.col }
  }
}

// Output can replace a wide character under a stationary handle, or put one there.
export function selectionColumnsChanged(scope: TerminalDocumentScope) {
  const applied = scope.sel?.appliedColumns
  if (!applied) {
    return false
  }
  const { start, end } = selRange(scope)!
  return start.col !== applied.start || end.col !== applied.end
}

export function applyXtermSelection(scope: TerminalDocumentScope) {
  if (!scope.term || !scope.sel) {
    return
  }
  const r = selRange(scope)
  if (!r) {
    return
  }
  // term.select needs buffer-absolute rows; subtracting viewportY would highlight and copy the wrong scrollback.
  let length: number
  if (r.start.row === r.end.row) {
    length = Math.max(1, r.end.col - r.start.col + 1)
  } else {
    const first = scope.term.cols - r.start.col
    const middle = Math.max(0, r.end.row - r.start.row - 1) * scope.term.cols
    const last = r.end.col + 1
    length = first + middle + last
  }
  try {
    scope.term.select(r.start.col, r.start.row, length)
    scope.sel.appliedColumns = { start: r.start.col, end: r.end.col }
  } catch {}
}
