import { diffArrays } from 'diff'
import { withoutByteOrderMark } from '../../../../../shared/text/byte-order-mark'

/** Pathological diffs give up rather than stall typing; blame then hides until the next edit. */
const DIFF_TIMEOUT_MS = 50

export const UNCOMMITTED_LINE = -1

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
  bufferLines: string[]
): Int32Array | null {
  // The final editor row must never match a real blank line.
  const logicalBufferLines = bufferLines.at(-1) === '' ? bufferLines.slice(0, -1) : bufferLines
  const changes = diffArrays(lines, logicalBufferLines, { timeout: DIFF_TIMEOUT_MS })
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

type LineRange = { line: number; endLine?: number }

/** The committed lines (1-based) behind a buffer range; new lines map to the place they were added at. */
export function mapBufferRangeToHead(
  headText: string,
  bufferLines: string[],
  range: LineRange
): LineRange {
  const head = splitBlameLines(headText)
  const mapping = mapBufferLinesToHead(head, bufferLines)
  if (!mapping || head.lines.length === 0) {
    return range
  }
  const isCommitted = (headLine: number): boolean => headLine !== UNCOMMITTED_LINE
  const committed = mapping.slice(range.line - 1, range.endLine ?? range.line).filter(isCommitted)
  const last = committed.at(-1)
  if (last !== undefined) {
    return { line: committed[0] + 1, endLine: last + 1 }
  }
  const above = mapping.slice(0, range.line - 1).findLast(isCommitted) ?? UNCOMMITTED_LINE
  return { line: Math.min(above + 2, head.lines.length) }
}
