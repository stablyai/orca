import { getLineText } from '../viewport/cell-geometry'
import type { TerminalDocumentScope, TerminalDocumentSelection } from '../document-scope'
import type { TerminalDocumentBuffer, TerminalDocumentLine } from '../document-terminal-shape'
import { isTerminalWordSeparator } from '../../../../../src/shared/terminal/input/terminal-word-separator'

// Match xterm double-click: a space grows over spaces, anything else over non-separators.
// Unwritten cells always separate words in xterm, even when the setting leaves out space.
function joinsPressedWord(pressed: string, text: string, separators: string, blank = false) {
  return pressed === ' ' ? text === ' ' : !blank && !isTerminalWordSeparator(text, separators)
}

type SelectionUnit = { text: string; start: number; end: number; blank?: boolean }

// One segmenter for every row a wrapped word spans; building one per row doubles a long walk.
let graphemeSegmenter: Intl.Segmenter | null = null

function selectionUnits(line: TerminalDocumentLine, cols: number): SelectionUnit[] | null {
  const cells: SelectionUnit[] = []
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
    cells.push({ text: chars || ' ', start: col, end: col + width - 1, blank: !chars })
    col += width
  }
  if (typeof Intl.Segmenter !== 'function') {
    return cells
  }
  // A grapheme can occupy several xterm cells; UTF-16 length is never its cell width.
  const columns = cells.flatMap((cell) => Array.from({ length: cell.text.length }, () => cell))
  const text = cells.map((cell) => cell.text).join('')
  return Array.from(
    (graphemeSegmenter ??= new Intl.Segmenter(undefined, { granularity: 'grapheme' })).segment(
      text
    ),
    (part) => ({
      text: part.segment,
      start: columns[part.index].start,
      end: columns[part.index + part.segment.length - 1].end,
      blank: columns[part.index].blank
    })
  )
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

export function seedWordSelection(scope: TerminalDocumentScope, col: number, absRow: number) {
  const separators = scope.wordSeparator
  const cells = wordCellRange(
    scope.term?.buffer.active,
    col,
    absRow,
    scope.term?.cols ?? 0,
    separators
  )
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

// A handle can land on either half of a wide cell. Past `cols`, rows can hold stale cells.
function isWideCellTail(scope: TerminalDocumentScope, col: number, row: number) {
  const term = scope.term
  if (!term || col <= 0 || col >= term.cols) {
    return false
  }
  const line = term.buffer.active.getLine(row)
  return line?.getCell?.(col - 1)?.getWidth?.() === 2
}

// A handle can land inside a multi-cell grapheme (such as a flag emoji split across two
// width-1 regional indicator cells) or on either half of a width-2 cell.
function expandEndpointToGrapheme(
  scope: TerminalDocumentScope,
  point: TerminalDocumentSelection['anchor'],
  edge: 'start' | 'end'
): TerminalDocumentSelection['anchor'] {
  const term = scope.term
  if (!term || point.col < 0 || point.col >= term.cols) {
    return point
  }
  const line = term.buffer.active.getLine(point.row)
  const units = line ? selectionUnits(line, term.cols) : null
  if (units) {
    const unit = units.find((u) => u.start <= point.col && point.col <= u.end)
    if (unit) {
      const col = edge === 'start' ? unit.start : unit.end
      return col === point.col ? point : { ...point, col }
    }
    return point
  }
  if (edge === 'start') {
    return isWideCellTail(scope, point.col, point.row) ? { ...point, col: point.col - 1 } : point
  }
  return isWideCellTail(scope, point.col + 1, point.row) ? { ...point, col: point.col + 1 } : point
}

export function selRange(scope: TerminalDocumentScope): TerminalSelectionRange | null {
  if (!scope.sel) {
    return null
  }
  const { anchor, focus } = scope.sel
  const [start, end] = isStartFirst(anchor, focus) ? [anchor, focus] : [focus, anchor]
  return {
    start: expandEndpointToGrapheme(scope, start, 'start'),
    end: expandEndpointToGrapheme(scope, end, 'end')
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
