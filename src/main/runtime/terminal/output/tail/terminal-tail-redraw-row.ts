import { ownRetainedString } from '#shared/text/own-retained-string'
import { isHighSurrogate, isLowSurrogate } from '#shared/text/surrogate-safe-text-slice'
import type { RetainedCutRange } from './terminal-tail-cut-ranges'

// Splice strings once per run; unchanged/revisited rows reuse cached newline snapshots.
export type RetainedTerminalRow = {
  text: string
  /** Right-trimmed snapshot; null after a content change. */
  snapshot: string | null
  /** Index after the last non-space/tab, or -1 when unknown. */
  contentEnd: number
  /** Lower bound on the all-space prefix, so a repeated erase-to-start is a no-op. */
  blankPrefix: number
  /** Upper bound on the backing string `text` may slice; 0 when `text` owns its storage. */
  backing: number
  completed: boolean
  /** Some surviving content came from a line whose start was cut. */
  cut: boolean
  cutRanges: RetainedCutRange[]
}

export function retainedRow(
  text: string,
  completed: boolean,
  cutRanges: readonly RetainedCutRange[] = []
): RetainedTerminalRow {
  // A carried row may be a snapshot that slices up to twice its length.
  const retainedCutRanges =
    cutRanges.length > 0 && text.length > 0
      ? cutRanges
          .slice()
          .map((range) => ({ start: range.start, end: Math.min(range.end, text.length) }))
          .filter((range) => range.end > range.start)
      : []
  return {
    text,
    snapshot: null,
    contentEnd: -1,
    blankPrefix: 0,
    backing: 2 * text.length,
    completed,
    cut: retainedCutRanges.length > 0,
    cutRanges: retainedCutRanges
  }
}

function removeCutColumns(row: RetainedTerminalRow, start: number, end: number): void {
  if (row.cutRanges.length === 0 || end <= start) {
    return
  }
  const next: RetainedCutRange[] = []
  for (const range of row.cutRanges) {
    if (range.end <= start || range.start >= end) {
      next.push(range)
      continue
    }
    if (range.start < start) {
      next.push({ start: range.start, end: start })
    }
    if (range.end > end) {
      next.push({ start: end, end: range.end })
    }
  }
  row.cutRanges = next
  row.cut = next.length > 0
}

function clearCutState(row: RetainedTerminalRow): void {
  row.cutRanges = []
  row.cut = false
}

function isTrimmedWhitespace(code: number): boolean {
  return code === 0x20 || code === 0x09
}

/** Write source[start, end) at `column`; identical characters leave the row clean. */
export function writeRetainedRow(
  row: RetainedTerminalRow,
  column: number,
  source: string,
  start: number,
  end: number
): void {
  const text = row.text
  const runLength = end - start
  const replacesWholeRow = column === 0 && runLength >= text.length
  const overlap = Math.max(0, Math.min(text.length - column, runLength))
  let offset = 0
  while (
    offset < overlap &&
    text.charCodeAt(column + offset) === source.charCodeAt(start + offset)
  ) {
    offset += 1
  }
  if (offset === runLength) {
    removeCutColumns(row, column, column + runLength)
    return
  }
  let writeStart = column
  let writeEnd = column + runLength
  // Why own: the row can outlive this chunk as a tail line, and a long run is a slice of it.
  if (replacesWholeRow) {
    row.text = ownRetainedString(source.slice(start, end))
    row.backing = 0
    clearCutState(row)
  } else if (column >= text.length) {
    const gap = column - text.length
    const run = ownRetainedString(source.slice(start, end))
    row.text = gap > 0 ? `${text}${' '.repeat(gap)}${run}` : `${text}${run}`
  } else {
    // Skip the identical prefix so a write past the row end can append instead of splicing.
    const at = column + offset
    const run = ownRetainedString(source.slice(start + offset, end))
    if (offset === overlap) {
      row.text = `${text}${run}`
    } else {
      // Why: columns are UTF-16 units, so writing or erasing one half of a surrogate pair would
      // strand the other half; clear both, as a terminal clears the whole wide cell.
      const strandsHigh =
        isHighSurrogate(text.charCodeAt(at - 1)) &&
        !isLowSurrogate(source.charCodeAt(start + offset))
      const strandsLow =
        isLowSurrogate(text.charCodeAt(writeEnd)) && !isHighSurrogate(source.charCodeAt(end - 1))
      const head = strandsHigh ? `${text.slice(0, at - 1)} ` : text.slice(0, at)
      const tail = strandsLow ? ` ${text.slice(writeEnd + 1)}` : text.slice(writeEnd)
      row.text = `${head}${run}${tail}`
      row.backing = Math.max(row.backing, text.length)
      if (strandsHigh) {
        writeStart = at - 1
      }
      if (strandsLow) {
        writeEnd += 1
      }
    }
  }
  noteWrite(row, writeStart, writeEnd, writtenEnd(column, source, start, end))
  removeCutColumns(row, writeStart, writeEnd)
}

function writtenEnd(column: number, source: string, start: number, end: number): number {
  for (let index = end - 1; index >= start; index -= 1) {
    if (!isTrimmedWhitespace(source.charCodeAt(index))) {
      return column + index + 1 - start
    }
  }
  return -1
}

/** Note a content-changing write of [column, runEnd) whose last non-whitespace ends at `written`. */
function noteWrite(
  row: RetainedTerminalRow,
  column: number,
  runEnd: number,
  written: number
): void {
  row.snapshot = null
  row.blankPrefix = Math.min(row.blankPrefix, column)
  const contentEnd = row.contentEnd
  if (contentEnd > runEnd) {
    return
  }
  if (contentEnd === -1) {
    // Unknown content may survive past the run.
    row.contentEnd = runEnd >= row.text.length ? written : -1
  } else if (written !== -1) {
    row.contentEnd = written
  } else if (contentEnd > column) {
    row.contentEnd = -1
  }
}

/** CSI K in modes 0/1/2 at `column`; other modes are no-ops. */
export function eraseRetainedRow(row: RetainedTerminalRow, mode: number, column: number): void {
  const text = row.text
  if (mode === 2 || mode === 0) {
    let keep = mode === 2 ? 0 : column
    if (keep > 0 && isLowSurrogate(text.charCodeAt(keep))) {
      keep -= 1
    }
    if (keep === 0) {
      clearCutState(row)
    } else {
      removeCutColumns(row, keep, text.length)
    }
    if (keep >= text.length) {
      return
    }
    row.text = keep === 0 ? '' : text.slice(0, keep)
    row.backing = keep === 0 ? 0 : Math.max(row.backing, text.length)
    ownShrunkText(row)
    row.snapshot = null
    row.blankPrefix = Math.min(row.blankPrefix, keep)
    if (row.contentEnd > keep) {
      row.contentEnd = -1
    }
    return
  }
  if (mode !== 1) {
    return
  }
  let blankCount = Math.min(column + 1, text.length)
  if (isLowSurrogate(text.charCodeAt(blankCount))) {
    blankCount += 1
  }
  let firstNonBlank = row.blankPrefix
  while (firstNonBlank < blankCount && text.charCodeAt(firstNonBlank) === 0x20) {
    firstNonBlank += 1
  }
  row.blankPrefix = Math.max(row.blankPrefix, blankCount)
  removeCutColumns(row, 0, blankCount)
  if (firstNonBlank >= blankCount) {
    return
  }
  row.text = `${' '.repeat(blankCount)}${text.slice(blankCount)}`
  row.backing = Math.max(row.backing, text.length)
  row.snapshot = null
  if (row.contentEnd !== -1 && row.contentEnd <= blankCount) {
    row.contentEnd = 0
  }
}

/** The right-trimmed row text; rebuilt only after a content change. */
export function retainedRowSnapshot(row: RetainedTerminalRow): string {
  if (row.snapshot !== null) {
    return row.snapshot
  }
  const text = row.text
  let end = row.contentEnd
  if (end === -1) {
    end = text.length
    while (end > 0 && isTrimmedWhitespace(text.charCodeAt(end - 1))) {
      end -= 1
    }
    row.contentEnd = end
  }
  if (end === text.length) {
    ownShrunkText(row)
    row.snapshot = row.text
  } else {
    // Why own a short trim: the slice would otherwise pin the whole padded row while retained.
    const backing = Math.max(row.backing, text.length)
    row.snapshot = end * 2 < backing ? ownRetainedString(text.slice(0, end)) : text.slice(0, end)
  }
  return row.snapshot
}

// Repeated half-row erases can keep the original backing string; measure cumulative shrink, not each erase alone.
function ownShrunkText(row: RetainedTerminalRow): void {
  if (row.backing > 2 * row.text.length) {
    row.text = ownRetainedString(row.text)
    row.backing = 0
  }
}
