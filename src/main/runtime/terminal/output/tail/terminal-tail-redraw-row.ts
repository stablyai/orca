import { ownRetainedString } from '../../../../../shared/text/own-retained-string'
import {
  graphemeBoundaryCeil,
  graphemeBoundaryFloor,
  isHighSurrogate,
  isLowSurrogate
} from '../../../../../shared/text/surrogate-safe-text-slice'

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
}

export function retainedRow(text: string, completed: boolean): RetainedTerminalRow {
  // A carried row may be a snapshot that slices up to twice its length.
  return {
    text,
    snapshot: null,
    contentEnd: -1,
    blankPrefix: 0,
    backing: 2 * text.length,
    completed
  }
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
  const overlap = Math.max(0, Math.min(text.length - column, runLength))
  let offset = 0
  while (
    offset < overlap &&
    text.charCodeAt(column + offset) === source.charCodeAt(start + offset)
  ) {
    offset += 1
  }
  if (offset === runLength) {
    return
  }
  let writeStart = column
  let writeEnd = column + runLength
  // Why own: the row can outlive this chunk as a tail line, and a long run is a slice of it.
  if (column === 0 && runLength >= text.length) {
    row.text = ownRetainedString(source.slice(start, end))
    row.backing = 0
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
      // Why: columns are UTF-16 units, so writing or erasing part of a multi-unit grapheme cluster
      // would strand its remaining code units; blank the whole cluster, as a terminal clears a cell.
      // A run that carries the cluster on (a chunk split inside an emoji) strands nothing.
      const headFloor = graphemeBoundaryFloor(text, column)
      const headCut =
        headFloor < column && continuesCluster(text, headFloor, column, source, start, end)
          ? column
          : headFloor
      const keepsLowHalf =
        isHighSurrogate(source.charCodeAt(end - 1)) && isLowSurrogate(text.charCodeAt(writeEnd))
      const tailCut = keepsLowHalf ? writeEnd : graphemeBoundaryCeil(text, writeEnd)
      const head =
        headCut < column
          ? `${text.slice(0, headCut)}${' '.repeat(column - headCut)}${text.slice(column, at)}`
          : text.slice(0, at)
      const tail =
        tailCut > writeEnd
          ? `${' '.repeat(tailCut - writeEnd)}${text.slice(tailCut)}`
          : text.slice(writeEnd)
      row.text = `${head}${run}${tail}`
      row.backing = Math.max(row.backing, text.length)
      if (headCut < writeStart) {
        writeStart = headCut
      }
      if (tailCut > writeEnd) {
        writeEnd = tailCut
      }
    }
  }
  noteWrite(row, writeStart, writeEnd, writtenEnd(column, source, start, end))
}

/** Whether source[start, end) carries on the cluster that text[headFloor, column) begins. */
function continuesCluster(
  text: string,
  headFloor: number,
  column: number,
  source: string,
  start: number,
  end: number
): boolean {
  // Why first: the segmenter joins a lone high surrogate to a mark after it, which would strand it.
  if (isHighSurrogate(text.charCodeAt(column - 1)) && isLowSurrogate(text.charCodeAt(column))) {
    return isLowSurrogate(source.charCodeAt(start))
  }
  // A break depends only on the text before it, so the cluster's head and one code point decide.
  const seam = column - headFloor
  const probe = `${text.slice(headFloor, column)}${source.slice(start, Math.min(end, start + 2))}`
  return graphemeBoundaryFloor(probe, seam) < seam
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
    if (keep > 0 && keep < text.length) {
      keep = graphemeBoundaryFloor(text, keep)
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
  if (blankCount > 0 && blankCount < text.length) {
    blankCount = graphemeBoundaryCeil(text, blankCount)
  }
  let firstNonBlank = row.blankPrefix
  while (firstNonBlank < blankCount && text.charCodeAt(firstNonBlank) === 0x20) {
    firstNonBlank += 1
  }
  row.blankPrefix = Math.max(row.blankPrefix, blankCount)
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
