import {
  hasCanonicalNumericCsiParams,
  parseAnsiControlSequence
} from '../terminal-ansi-normalization'
import { ownRetainedString } from '#shared/text/own-retained-string'
import { sliceTailAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import {
  clampTerminalPreviewCursor,
  isDefaultTailCursor,
  retainPartialLineBlanks,
  trimTerminalLineRight
} from './terminal-tail-line-controls'
import { MAX_TAIL_CHARS, MAX_TAIL_LINES, MAX_TAIL_PARTIAL_CHARS } from './terminal-tail-limits'
import {
  eraseRetainedRow,
  retainedRow,
  retainedRowSnapshot,
  writeRetainedRow,
  type RetainedTerminalRow
} from './terminal-tail-redraw-row'
import {
  rowsBelowCharacters,
  takeRowsBelow,
  wrapsAt,
  type RetainedTailRowsBelow
} from './terminal-tail-rows-below'

export const EMPTY_CUT_LINE_OFFSETS: readonly number[] = []

export function completedCutLineOffsets(cut: boolean, count: number): readonly number[] {
  if (!cut || count <= 0) {
    return EMPTY_CUT_LINE_OFFSETS
  }
  const offsets: number[] = []
  for (let index = 0; index < count; index += 1) {
    offsets.push(index)
  }
  return offsets
}

export function appendNormalizedToMultilineTailBufferUnwindowed(
  previousLines: string[],
  boundedPreviousPartialLine: string,
  normalizedChunk: string,
  previousPartialLineCut: boolean,
  previousRedrawCursor: RetainedTailRedrawCursor | null,
  columns?: number
): {
  lines: string[]
  partialLine: string
  redrawCursor: RetainedTailRedrawCursor | null
  truncated: boolean
  partialLineCut: boolean
  newlyCompletedCutLineOffsets: readonly number[]
  droppedLeadingRows: boolean
  newCompleteLines: number
  newlyCompletedLines: string[]
} {
  const rows: RetainedTerminalRow[] = [
    ...previousLines.map((line) => retainedRow(line, true)),
    retainedRow(boundedPreviousPartialLine, false)
  ]
  let cursorRow = previousRedrawCursor
    ? Math.max(0, rows.length - 1 - previousRedrawCursor.rowFromEnd)
    : rows.length - 1
  let cursorColumn = previousRedrawCursor?.column ?? boundedPreviousPartialLine.length
  const rowsBefore = previousRedrawCursor?.rowsBelow ?? []
  rows.splice(cursorRow + 1, 1, ...rowsBefore.map((row) => retainedRow(row.text, row.completed)))
  let newCompleteLines = 0
  const newlyCompletedLines: string[] = []
  let newlyCompletedLineCharacters = 0
  let newlyCompletedLineStart = 0
  let truncated = previousPartialLineCut
  let droppedLeadingRows = false

  const retainNewlyCompletedLine = (line: string): void => {
    newlyCompletedLines.push(line)
    newlyCompletedLineCharacters += line.length
    while (
      newlyCompletedLines.length - newlyCompletedLineStart > MAX_TAIL_LINES ||
      newlyCompletedLineCharacters > MAX_TAIL_CHARS
    ) {
      newlyCompletedLineCharacters -= newlyCompletedLines[newlyCompletedLineStart]!.length
      newlyCompletedLineStart += 1
    }
    // Why: a single PTY chunk can carry unbounded newlines; compact in batches while retaining the suffix needed for stable pagination.
    if (newlyCompletedLineStart >= MAX_TAIL_LINES) {
      newlyCompletedLines.splice(0, newlyCompletedLineStart)
      newlyCompletedLineStart = 0
    }
  }

  const ensureCursorRow = (): void => {
    while (cursorRow >= rows.length) {
      rows.push(retainedRow('', false))
    }
  }
  // Rows before this index are already dropped by the line cap but not yet spliced out.
  let trimmedRows = 0
  const trimRows = (): void => {
    const excess = rows.length - trimmedRows - (MAX_TAIL_LINES + 1)
    if (excess <= 0) {
      return
    }
    trimmedRows += excess
    truncated = true
    droppedLeadingRows = true
    // Batch front splices to avoid O(lines × MAX_TAIL_LINES) work when one chunk replays long history.
    if (trimmedRows >= MAX_TAIL_LINES) {
      spliceTrimmedRows()
    }
  }
  const spliceTrimmedRows = (): void => {
    rows.splice(0, trimmedRows)
    cursorRow -= trimmedRows
    fittingFrom -= trimmedRows
    trimmedRows = 0
  }
  const moveCursorToColumn = (nextColumn: number): void => {
    cursorColumn = clampTerminalPreviewCursor(nextColumn)
  }
  const cursorRowForEdit = (): RetainedTerminalRow => {
    ensureCursorRow()
    const row = rows[cursorRow]!
    row.completed = false
    return row
  }
  const writeText = (start: number, end: number): void => {
    writeRetainedRow(cursorRowForEdit(), cursorColumn, normalizedChunk, start, end)
    cursorColumn += end - start
  }
  // Rows from here down fit the terminal, except the cursor row, which is checked when left.
  let fittingFrom = cursorRow
  // Untrimmed: blanks past the edge wrap too.
  const rowWraps = (row: number): boolean => wrapsAt(rows[row]!.text, columns)
  // A wrapped row takes up several screen rows, so which row lies below it is unknown.
  const leaveRowDownward = (): void => {
    if (rowWraps(cursorRow)) {
      rows.length = cursorRow + 1
      fittingFrom = rows.length
    }
  }
  const moveUp = (count: number): void => {
    const target = Math.max(trimmedRows, cursorRow - count)
    let wraps = target < cursorRow && rowWraps(cursorRow)
    while (!wraps && fittingFrom > target + 1) {
      fittingFrom -= 1
      wraps = rowWraps(fittingFrom)
    }
    cursorRow = target
    if (wraps) {
      rows.length = cursorRow + 1
      fittingFrom = cursorRow
    }
  }
  const completeCursorRow = (): void => {
    const row = rows[cursorRow]!
    if (!row.completed) {
      row.completed = true
      newCompleteLines += 1
      retainNewlyCompletedLine(retainedRowSnapshot(row))
    }
  }
  const moveDown = (count: number): void => {
    leaveRowDownward()
    const target = Math.min(cursorRow + count, rows.length - 1)
    while (cursorRow < target) {
      completeCursorRow()
      cursorRow += 1
    }
  }
  const eraseLine = (mode: number): void => {
    eraseRetainedRow(cursorRowForEdit(), mode, cursorColumn)
  }

  for (let index = 0; index < normalizedChunk.length; index += 1) {
    const char = normalizedChunk[index]
    if (char === '\n') {
      ensureCursorRow()
      completeCursorRow()
      leaveRowDownward()
      cursorRow += 1
      cursorColumn = 0
      ensureCursorRow()
      trimRows()
      continue
    }
    if (char === '\r') {
      cursorColumn = 0
      continue
    }
    if (char === '\u0008') {
      cursorColumn = Math.max(0, cursorColumn - 1)
      continue
    }
    if (char === '\u001b') {
      const parsed = parseAnsiControlSequence(normalizedChunk, index)
      if (!parsed) {
        continue
      }
      index = parsed.endIndex
      if (parsed.kind !== 'csi' || !hasCanonicalNumericCsiParams(parsed.params)) {
        continue
      }
      const firstParam = parsed.firstParam ?? 1
      if (parsed.final === 'A') {
        moveUp(firstParam)
      } else if (parsed.final === 'B') {
        moveDown(firstParam)
      } else if (parsed.final === 'J') {
        rows.length = cursorRow + 1
        // 2J only says that the rows below are unknown, so it erases nothing here.
        eraseLine(parsed.firstParam === 2 ? -1 : 0)
      } else if (parsed.final === 'K') {
        eraseLine(parsed.firstParam ?? 0)
      } else if (parsed.final === 'G' || parsed.final === '`') {
        moveCursorToColumn(firstParam - 1)
      } else if (parsed.final === 'D') {
        cursorColumn = Math.max(0, cursorColumn - firstParam)
      } else if (parsed.final === 'C') {
        moveCursorToColumn(cursorColumn + firstParam)
      }
      continue
    }
    let textEnd = index + 1
    while (
      textEnd < normalizedChunk.length &&
      !isRedrawControlCode(normalizedChunk.charCodeAt(textEnd))
    ) {
      textEnd += 1
    }
    writeText(index, textEnd)
    index = textEnd - 1
  }

  spliceTrimmedRows()
  const rowsBelow = takeRowsBelow(rows, cursorRow)
  const finalized = finalizeRetainedTerminalRows(
    rows,
    MAX_TAIL_CHARS - rowsBelowCharacters(rowsBelow),
    cursorRow,
    cursorColumn,
    truncated,
    droppedLeadingRows,
    newCompleteLines,
    newlyCompletedLineStart > 0
      ? newlyCompletedLines.slice(newlyCompletedLineStart)
      : newlyCompletedLines
  )
  const partialLineCut =
    finalized.partialLineSliced ||
    (previousPartialLineCut && newCompleteLines === 0 && finalized.partialLine.length > 0)
  const cursor = finalized.redrawCursor ?? { rowFromEnd: 0, column: finalized.partialLine.length }
  return {
    lines: finalized.lines,
    partialLine: finalized.partialLine,
    redrawCursor: rowsBelow.length > 0 ? { ...cursor, rowsBelow } : finalized.redrawCursor,
    truncated: finalized.truncated,
    partialLineCut,
    droppedLeadingRows: finalized.droppedLeadingRows,
    newCompleteLines: finalized.newCompleteLines,
    newlyCompletedLines: finalized.newlyCompletedLines,
    newlyCompletedCutLineOffsets: completedCutLineOffsets(previousPartialLineCut, newCompleteLines)
  }
}

function isRedrawControlCode(code: number): boolean {
  return code === 0x0a || code === 0x0d || code === 0x08 || code === 0x1b
}

export type RetainedTailRedrawCursor = {
  rowFromEnd: number
  column: number
  rowsBelow?: RetainedTailRowsBelow
}

function finalizeRetainedTerminalRows(
  rows: RetainedTerminalRow[],
  maxChars: number,
  cursorRow: number,
  cursorColumn: number,
  initialTruncated: boolean,
  initialDroppedLeadingRows: boolean,
  newCompleteLines: number,
  newlyCompletedLines: string[]
): {
  lines: string[]
  partialLine: string
  redrawCursor: RetainedTailRedrawCursor | null
  truncated: boolean
  partialLineSliced: boolean
  droppedLeadingRows: boolean
  newCompleteLines: number
  newlyCompletedLines: string[]
} {
  let truncated = initialTruncated
  let droppedLeadingRows = initialDroppedLeadingRows
  let retainedRows = rows.map((row, index) => ({
    text:
      !row.completed && index === rows.length - 1
        ? retainPartialLineBlanks(row.text)
        : retainedRowSnapshot(row),
    completed: row.completed
  }))

  if (retainedRows.length > MAX_TAIL_LINES + 1) {
    const removeCount = retainedRows.length - (MAX_TAIL_LINES + 1)
    retainedRows = retainedRows.slice(removeCount)
    cursorRow = Math.max(0, cursorRow - removeCount)
    truncated = true
    droppedLeadingRows = true
  }

  let totalChars = retainedRows.reduce(
    (sum, row) => sum + trimTerminalLineRight(row.text).length,
    0
  )
  let trimStartIndex = 0
  while (trimStartIndex < retainedRows.length - 1 && totalChars > maxChars) {
    totalChars -= retainedRows[trimStartIndex]!.text.length
    trimStartIndex += 1
  }
  if (trimStartIndex > 0) {
    retainedRows = retainedRows.slice(trimStartIndex)
    cursorRow = Math.max(0, cursorRow - trimStartIndex)
    truncated = true
    droppedLeadingRows = true
  }

  const lastRow = retainedRows.at(-1)
  let partialLine = lastRow && !lastRow.completed ? lastRow.text : ''
  let lines = (lastRow && !lastRow.completed ? retainedRows.slice(0, -1) : retainedRows).map(
    (row) => row.text
  )

  let partialLineSliced = false
  if (partialLine.length > MAX_TAIL_PARTIAL_CHARS) {
    partialLine = sliceTailAtCodeUnitLimit(partialLine, MAX_TAIL_PARTIAL_CHARS)
    truncated = true
    partialLineSliced = true
  }
  if (lines.length > MAX_TAIL_LINES) {
    lines = lines.slice(lines.length - MAX_TAIL_LINES)
    truncated = true
    droppedLeadingRows = true
  }
  const outputRowCount = lines.length + 1
  const defaultCursorRow = outputRowCount - 1
  const redrawCursor =
    cursorRow === defaultCursorRow && isDefaultTailCursor(partialLine, cursorColumn)
      ? null
      : {
          rowFromEnd: Math.max(0, outputRowCount - 1 - cursorRow),
          column: clampTerminalPreviewCursor(cursorColumn)
        }

  return {
    lines,
    // Only partial lines accumulate backing slices across frames; written runs already own storage, and owning rows adds 20–36% TUI cost.
    partialLine: ownRetainedString(partialLine),
    redrawCursor,
    truncated,
    partialLineSliced,
    droppedLeadingRows,
    newCompleteLines,
    newlyCompletedLines
  }
}
