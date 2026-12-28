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
  // A diff can match an unchanged duplicate to the line we just edited.
  if (lines.length === bufferLines.length) {
    const changed = (line: string, i: number): boolean => line !== bufferLines[i]
    const edited = lines.findIndex(changed)
    if (edited === -1 || edited === lines.findLastIndex(changed)) {
      const mapping = new Int32Array(lines.length)
      for (let i = 0; i < lines.length; i++) {
        mapping[i] = i === edited ? UNCOMMITTED_LINE : (gitLines?.[i] ?? i)
      }
      return mapping
    }
  }

  const changes = diffArrays(lines, bufferLines, { timeout: DIFF_TIMEOUT_MS })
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
        mapping[bufferLine++] = gitLines?.[headLine] ?? headLine
        headLine++
      }
    }
  }
  return mapping
}
