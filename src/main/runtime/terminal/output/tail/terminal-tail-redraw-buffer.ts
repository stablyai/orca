import {
  hasCanonicalNumericCsiParams,
  parseAnsiControlSequence
} from '../terminal-ansi-normalization'
import { ownRetainedString } from '../../../../../shared/text/own-retained-string'
import { sliceTailAtCodeUnitLimit } from '../../../../../shared/text/surrogate-safe-text-slice'
import {
  clampTerminalPreviewCursor,
  isDefaultTailCursor,
  retainPartialLineBlanks,
  trimTerminalLineRight
} from './terminal-tail-line-controls'
import { MAX_TAIL_CHARS, MAX_TAIL_LINES, MAX_TAIL_PARTIAL_CHARS } from './terminal-tail-limits'
import {
  EMPTY_CUT_RANGES,
  EMPTY_CUT_RANGE_MAP,
  clipCutRanges,
  prefixCutRanges,
  type RetainedCutRange
} from './terminal-tail-cut-ranges'
import {
  eraseRetainedRow,
  retainedRow,
  retainedRowSnapshot,
  writeRetainedRow,
  type RetainedTerminalRow
} from './terminal-tail-redraw-row'

function rowCutRanges(
  index: number,
  previousCutRanges: ReadonlyMap<number, readonly RetainedCutRange[]> | undefined
): readonly RetainedCutRange[] {
  return previousCutRanges?.get(index) ?? EMPTY_CUT_RANGES
}

function recordCompletedCut(offsets: number[], cut: boolean, lineOffset: number): void {
  if (cut) {
    offsets.push(lineOffset)
  }
}

function retainedCompletedCutOffsets(offsets: readonly number[], droppedLines: number): number[] {
  return offsets.filter((offset) => offset >= droppedLines)
}

function completedRowCutRanges(
  rows: readonly { cutRanges: readonly RetainedCutRange[] }[],
  removedPrefix: number
): ReadonlyMap<number, readonly RetainedCutRange[]> {
  let rangesByRow: Map<number, readonly RetainedCutRange[]> | null = null
  for (let index = removedPrefix; index < rows.length; index += 1) {
    const ranges = rows[index]!.cutRanges
    if (ranges.length > 0) {
      rangesByRow ??= new Map()
      rangesByRow.set(index - removedPrefix, ranges)
    }
  }
  return rangesByRow ?? EMPTY_CUT_RANGE_MAP
}

export function appendNormalizedToMultilineTailBufferUnwindowed(
  previousLines: string[],
  boundedPreviousPartialLine: string,
  normalizedChunk: string,
  previousPartialLineCutRanges: readonly RetainedCutRange[],
  previousRedrawCursor: RetainedTailRedrawCursor | null,
  previousCutRanges?: ReadonlyMap<number, readonly RetainedCutRange[]>
): {
  lines: string[]
  partialLine: string
  redrawCursor: RetainedTailRedrawCursor | null
  truncated: boolean
  partialLineCut: boolean
  partialLineCutRanges: readonly RetainedCutRange[]
  newlyCompletedCutLineOffsets: number[]
  lineCutRanges: ReadonlyMap<number, readonly RetainedCutRange[]>
  droppedLeadingRows: boolean
  newCompleteLines: number
  newlyCompletedLines: string[]
} {
  const partialRow = retainedRow(boundedPreviousPartialLine, false, previousPartialLineCutRanges)
  const rows: RetainedTerminalRow[] = [
    ...previousLines.map((line, index) =>
      retainedRow(line, true, rowCutRanges(index, previousCutRanges))
    ),
    partialRow
  ]
  let cursorRow = previousRedrawCursor
    ? Math.max(0, rows.length - 1 - previousRedrawCursor.rowFromEnd)
    : rows.length - 1
  let cursorColumn = previousRedrawCursor?.column ?? boundedPreviousPartialLine.length
  let newCompleteLines = 0
  const newlyCompletedLines: string[] = []
  const newlyCompletedCutLineOffsets: number[] = []
  let newlyCompletedLineCharacters = 0
  let newlyCompletedLineStart = 0
  let droppedCompletedLines = 0
  let truncated = previousPartialLineCutRanges.length > 0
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
      droppedCompletedLines += 1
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
  const eraseLine = (mode: number): void => {
    eraseRetainedRow(cursorRowForEdit(), mode, cursorColumn)
  }

  for (let index = 0; index < normalizedChunk.length; index += 1) {
    const char = normalizedChunk[index]
    if (char === '\n') {
      ensureCursorRow()
      const row = rows[cursorRow]!
      recordCompletedCut(newlyCompletedCutLineOffsets, row.cut, newCompleteLines)
      row.completed = true
      newCompleteLines += 1
      retainNewlyCompletedLine(retainedRowSnapshot(row))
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
        cursorRow = Math.max(trimmedRows, cursorRow - firstParam)
        rows.splice(cursorRow + 1)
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
  const finalized = finalizeRetainedTerminalRows({
    rows,
    cursorRow,
    cursorColumn,
    initialTruncated: truncated,
    initialDroppedLeadingRows: droppedLeadingRows,
    newCompleteLines,
    newlyCompletedLines:
      newlyCompletedLineStart > 0
        ? newlyCompletedLines.slice(newlyCompletedLineStart)
        : newlyCompletedLines
  })
  return {
    ...finalized,
    newlyCompletedCutLineOffsets: retainedCompletedCutOffsets(
      newlyCompletedCutLineOffsets,
      droppedCompletedLines
    )
  }
}

function isRedrawControlCode(code: number): boolean {
  return code === 0x0a || code === 0x0d || code === 0x08 || code === 0x1b
}

export type RetainedTailRedrawCursor = {
  rowFromEnd: number
  column: number
}

function finalizeRetainedTerminalRows(input: {
  rows: RetainedTerminalRow[]
  cursorRow: number
  cursorColumn: number
  initialTruncated: boolean
  initialDroppedLeadingRows: boolean
  newCompleteLines: number
  newlyCompletedLines: string[]
}): {
  lines: string[]
  partialLine: string
  redrawCursor: RetainedTailRedrawCursor | null
  truncated: boolean
  partialLineCut: boolean
  partialLineCutRanges: readonly RetainedCutRange[]
  lineCutRanges: ReadonlyMap<number, readonly RetainedCutRange[]>
  droppedLeadingRows: boolean
  newCompleteLines: number
  newlyCompletedLines: string[]
} {
  let { cursorRow, cursorColumn } = input
  const {
    rows,
    initialTruncated,
    initialDroppedLeadingRows,
    newCompleteLines,
    newlyCompletedLines
  } = input
  let truncated = initialTruncated
  let droppedLeadingRows = initialDroppedLeadingRows
  let retainedRows = rows.map((row, index) => ({
    text:
      !row.completed && index === rows.length - 1
        ? retainPartialLineBlanks(row.text)
        : retainedRowSnapshot(row),
    completed: row.completed,
    cutRanges: row.cutRanges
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
  while (trimStartIndex < retainedRows.length - 1 && totalChars > MAX_TAIL_CHARS) {
    totalChars -= retainedRows[trimStartIndex]!.text.length
    trimStartIndex += 1
  }
  if (trimStartIndex > 0) {
    retainedRows = retainedRows.slice(trimStartIndex)
    cursorRow = Math.max(0, cursorRow - trimStartIndex)
    truncated = true
    droppedLeadingRows = true
  }
  while (
    retainedRows.length > 1 &&
    cursorRow < retainedRows.length - 1 &&
    retainedRows.at(-1)?.completed === false &&
    retainedRows.at(-1)?.text.length === 0
  ) {
    retainedRows.pop()
  }

  const lastRow = retainedRows.at(-1)
  let partialLine = lastRow && !lastRow.completed ? lastRow.text : ''
  const completedRows = lastRow && !lastRow.completed ? retainedRows.slice(0, -1) : retainedRows
  let lines = completedRows.map((row) => row.text)

  let partialLineCutRanges =
    lastRow !== undefined && !lastRow.completed
      ? clipCutRanges(lastRow.cutRanges, lastRow.text.length)
      : EMPTY_CUT_RANGES
  if (partialLine.length > MAX_TAIL_PARTIAL_CHARS) {
    partialLine = sliceTailAtCodeUnitLimit(partialLine, MAX_TAIL_PARTIAL_CHARS)
    truncated = true
    partialLineCutRanges = prefixCutRanges(partialLine.length)
  }
  if (lines.length > MAX_TAIL_LINES) {
    lines = lines.slice(lines.length - MAX_TAIL_LINES)
    truncated = true
    droppedLeadingRows = true
  }
  const lineCutRanges = completedRowCutRanges(completedRows, completedRows.length - lines.length)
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
    lineCutRanges,
    // Only partial lines accumulate backing slices across frames; written runs already own storage, and owning rows adds 20–36% TUI cost.
    partialLine: ownRetainedString(partialLine),
    redrawCursor,
    truncated,
    partialLineCut: partialLineCutRanges.length > 0,
    partialLineCutRanges,
    droppedLeadingRows,
    newCompleteLines,
    newlyCompletedLines
  }
}
