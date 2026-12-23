import { diffArrays } from 'diff'
import type { GitBlameResult } from '../../../../../shared/git/blame/git-blame-types'
import { withoutByteOrderMark } from '../../../../../shared/text/byte-order-mark'

/** Pathological diffs give up rather than stall typing; blame then hides until the next edit. */
const DIFF_TIMEOUT_MS = 50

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

/** Split like Monaco does: its lines hold no BOM, and `\r` is ignored so CRLF checkouts don't read as edits. */
export function splitBlameLines(text: string): string[] {
  return withoutByteOrderMark(text)
    .split('\n')
    .map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line))
}

/**
 * Map each buffer line (0-based) to the HEAD line it came from, or UNCOMMITTED_LINE for lines
 * added or changed since HEAD. Returns null when the diff gave up.
 */
export function mapBufferLinesToHead(
  headLines: string[],
  bufferLines: string[]
): Int32Array | null {
  const changes = diffArrays(headLines, bufferLines, { timeout: DIFF_TIMEOUT_MS })
  if (!changes) {
    return null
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
        mapping[bufferLine++] = headLine++
      }
    }
  }
  return mapping
}
