import { diffArrays } from 'diff'
import type { GitBlameResult } from '#shared/git/blame/git-blame-types'
import { withoutByteOrderMark } from '#shared/text/byte-order-mark'

/** Pathological diffs give up rather than stall typing; blame then hides until the next edit. */
const DIFF_TIMEOUT_MS = 50
const RANGE_DIFF_TIMEOUT_MS = 10
/** Above this, splitting and comparing the lines alone can take longer than a frame. */
const MAX_RANGE_DIFF_LINES = 20_000

export const UNCOMMITTED_LINE = -1

export type ReadyBlame = Extract<GitBlameResult, { kind: 'ready' }>

/** Baseline of a file HEAD doesn't have: every line is uncommitted. */
export const NEW_FILE_BLAME: ReadyBlame = {
  kind: 'ready',
  headOid: '',
  commits: [],
  ranges: [],
  headText: ''
}

export function commitIndexForHeadLine(ranges: number[], headLine: number): number {
  const line = headLine + 1
  let low = 0
  let high = ranges.length / 3 - 1
  while (low <= high) {
    const mid = (low + high) >> 1
    const start = ranges[mid * 3]
    if (line < start) {
      high = mid - 1
    } else if (line >= start + ranges[mid * 3 + 1]) {
      low = mid + 1
    } else {
      return ranges[mid * 3 + 2]
    }
  }
  return -1
}

type BlameHeadLines = { lines: string[]; gitLines?: Int32Array; finalEditorGitLine?: number }

export function splitBlameLines(text: string): BlameHeadLines {
  const source = withoutByteOrderMark(text)
  const hasCarriageReturn = source.includes('\r')
  const lines = hasCarriageReturn ? source.split(/\r\n?|\n/) : source.split('\n')

  let gitLines: Int32Array | undefined
  if (hasCarriageReturn && /\r(?!\n)/.test(source)) {
    // Git splits only at LF. Keep Monaco's empty final row outside the last blame range.
    gitLines = new Int32Array(lines.length)
    let row = 0
    let gitLine = 0
    for (const ending of source.matchAll(/\r\n?|\n/g)) {
      if (ending[0] !== '\r' || ending.index === source.length - 1) {
        gitLine++
      }
      gitLines[++row] = gitLine
    }
  }

  if (lines.at(-1) === '') {
    const finalEditorLine = lines.length - 1
    lines.pop()
    return { lines, gitLines, finalEditorGitLine: gitLines?.[finalEditorLine] ?? finalEditorLine }
  }
  return { lines, gitLines }
}

/**
 * Map each buffer line (0-based) to the HEAD line it came from, or UNCOMMITTED_LINE for lines
 * added or changed since HEAD. Returns null when the diff gave up.
 */
export function mapBufferLinesToHead(
  { lines, gitLines, finalEditorGitLine }: BlameHeadLines,
  bufferLines: string[],
  timeout = DIFF_TIMEOUT_MS
): Int32Array | null {
  // The final editor row must never match a real blank line.
  const logicalBufferLines = bufferLines.at(-1) === '' ? bufferLines.slice(0, -1) : bufferLines
  const changes = diffArrays(lines, logicalBufferLines, { timeout })
  if (!changes) {
    return null
  }

  // A single replacement can straddle a run of duplicates. Keep the edits together before the run.
  const first = changes.findIndex((part) => part.added || part.removed)
  const last = changes.findLastIndex((part) => part.added || part.removed)
  if (last === first + 2 && lines.length === logicalBufferLines.length) {
    const run = changes[first + 1]
    const lastEdit = changes[last]
    if (
      changes[first].count === 1 &&
      lastEdit.count === 1 &&
      changes[first].added !== lastEdit.added &&
      run.value.every((line) => line === lastEdit.value[0])
    ) {
      changes[first + 1] = lastEdit
      changes[last] = run
    }
  }

  const mapping = new Int32Array(bufferLines.length)
  let headLine = 0
  let bufferLine = 0
  for (const change of changes) {
    const count = change.count
    if (change.removed) {
      headLine += count
    } else if (change.added) {
      mapping.fill(UNCOMMITTED_LINE, bufferLine, bufferLine + count)
      bufferLine += count
    } else {
      for (let i = 0; i < count; i++) {
        mapping[bufferLine++] = gitLines?.[headLine] ?? headLine
        headLine++
      }
    }
  }
  if (logicalBufferLines.length < bufferLines.length) {
    mapping[logicalBufferLines.length] = finalEditorGitLine ?? UNCOMMITTED_LINE
  }
  return mapping
}

/** Diffs only the lines both sides have between the first and last edit: a changed line never matches, and
 *  thousands of them are what makes the full diff slow. */
function mapSharedLinesToHead(head: BlameHeadLines, bufferLines: string[]): Int32Array | null {
  const headEnd = head.lines.length
  const bufferEnd = bufferLines.at(-1) === '' ? bufferLines.length - 1 : bufferLines.length
  const shorter = Math.min(headEnd, bufferEnd)
  let start = 0
  while (start < shorter && head.lines[start] === bufferLines[start]) {
    start++
  }
  let tail = 0
  while (
    tail < shorter - start &&
    head.lines[headEnd - 1 - tail] === bufferLines[bufferEnd - 1 - tail]
  ) {
    tail++
  }

  const editedHead = head.lines.slice(start, headEnd - tail)
  const editedBuffer = bufferLines.slice(start, bufferEnd - tail)
  const inHead = new Set(editedHead)
  const inBuffer = new Set(editedBuffer)
  const gitLineOf = (row: number): number => head.gitLines?.[row] ?? row
  const shared = mapBufferLinesToHead(
    {
      lines: editedHead.filter((line) => inBuffer.has(line)),
      gitLines: Int32Array.from(
        editedHead.flatMap((line, row) => (inBuffer.has(line) ? [gitLineOf(start + row)] : []))
      )
    },
    // The mapper sets an empty final row apart, so a real blank line must not come last.
    [...editedBuffer.filter((line) => inHead.has(line)), ''],
    RANGE_DIFF_TIMEOUT_MS
  )
  if (!shared) {
    return null
  }
  let sharedRow = 0
  return Int32Array.from(bufferLines, (line, row) => {
    if (row < start) {
      return gitLineOf(row)
    }
    if (row >= bufferEnd - tail) {
      return row < bufferEnd ? gitLineOf(row - bufferEnd + headEnd) : UNCOMMITTED_LINE
    }
    return inHead.has(line) ? shared[sharedRow++] : UNCOMMITTED_LINE
  })
}

type LineRange = { line: number; endLine?: number }

/** The committed lines (1-based) behind a buffer range: a changed line stands for the one it replaced, a new
 *  one for the place it was added at. */
export function mapBufferRangeToHead(
  headText: string,
  bufferLines: string[],
  range: LineRange
): LineRange {
  if (bufferLines.length > MAX_RANGE_DIFF_LINES) {
    return range
  }
  const head = splitBlameLines(headText)
  if (head.lines.length > MAX_RANGE_DIFF_LINES) {
    return range
  }
  const mapping = mapSharedLinesToHead(head, bufferLines)
  const headCount = head.finalEditorGitLine ?? (head.gitLines?.at(-1) ?? head.lines.length - 1) + 1
  if (!mapping || headCount === 0) {
    return range
  }
  // The empty row after the last line break is numbered past the last line.
  const isCommitted = (headLine: number): boolean =>
    headLine !== UNCOMMITTED_LINE && headLine < headCount
  const headLineOf = (row: number, whereAdded: 'above' | 'below'): number => {
    if (isCommitted(mapping[row])) {
      return mapping[row]
    }
    const rowAbove = mapping.subarray(0, row).findLastIndex(isCommitted)
    const above = rowAbove === -1 ? -1 : mapping[rowAbove]
    const below = mapping.subarray(row + 1).find(isCommitted) ?? headCount
    const replaced = below - above - 1
    if (replaced > 0) {
      return above + Math.min(row - rowAbove, replaced)
    }
    return whereAdded === 'above' ? above : below
  }
  const line = Math.min(headLineOf(range.line - 1, 'below'), headCount - 1)
  return range.endLine === undefined
    ? { line: line + 1 }
    : { line: line + 1, endLine: Math.max(line, headLineOf(range.endLine - 1, 'above')) + 1 }
}
