import { diffArrays } from 'diff'
import { withoutByteOrderMark } from '../../../../../shared/text/byte-order-mark'

/** Pathological diffs give up rather than stall typing; blame then hides until the next edit. */
const DIFF_TIMEOUT_MS = 50

export const UNCOMMITTED_LINE = -1

type BlameHeadLines = { lines: string[]; gitLines?: Int32Array }

export function splitBlameLines(text: string): BlameHeadLines {
  const source = withoutByteOrderMark(text)
  if (!source.includes('\r')) {
    return { lines: source.split('\n') }
  }
  const lines = source.split(/\r\n?|\n/)
  if (!/\r(?!\n)/.test(source)) {
    return { lines }
  }

  // Git splits only at LF. Keep Monaco's empty final row outside the last blame range.
  const gitLines = new Int32Array(lines.length)
  let row = 0
  let gitLine = 0
  for (const ending of source.matchAll(/\r\n?|\n/g)) {
    if (ending[0] !== '\r' || ending.index === source.length - 1) {
      gitLine++
    }
    gitLines[++row] = gitLine
  }
  return { lines, gitLines }
}

/**
 * Map each buffer line (0-based) to the HEAD line it came from, or UNCOMMITTED_LINE for lines
 * added or changed since HEAD. Returns null when the diff gave up.
 */
export function mapBufferLinesToHead(
  { lines, gitLines }: BlameHeadLines,
  bufferLines: string[]
): Int32Array | null {
  const changes = diffArrays(lines, bufferLines, { timeout: DIFF_TIMEOUT_MS })
  if (!changes) {
    return null
  }

  // A single replacement can straddle a run of duplicates. Keep the edits together before the run.
  const first = changes.findIndex((part) => part.added || part.removed)
  const last = changes.findLastIndex((part) => part.added || part.removed)
  if (last === first + 2 && lines.length === bufferLines.length) {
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
  return mapping
}
