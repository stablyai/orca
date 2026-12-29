import type { PRComment } from '#shared/github/comments/comment-types'

type ReviewRange = {
  side?: string | null
  startSide?: string | null
  line?: number | null
  startLine?: number | null
  originalLine?: number | null
  originalStartLine?: number | null
  diffHunk?: string | null
}

/** Where a comment's range starts, numbered in the file version its end is in. */
export function reviewRangeStart(
  range: ReviewRange
): Pick<PRComment, 'startLine' | 'removedLinesBeforeStart'> {
  const { startSide, originalStartLine } = range
  const asSent = { startLine: range.startLine ?? originalStartLine ?? undefined }
  const end = range.line ?? range.originalLine
  if (!startSide || startSide === (range.side ?? 'RIGHT') || !end) {
    return asSent
  }
  const [header = '', ...rows] = range.diffHunk?.split('\n') ?? []
  const firstLines = /^@@ -(\d+)\S* \+(\d+)/.exec(header)
  if (!firstLines) {
    return asSent
  }
  // GitHub numbers a start on the other side in the other version; the hunk ends on the range's last line.
  const [startSign, endSign] = startSide === 'LEFT' ? ['-', '+'] : ['+', '-']
  let startSideLine = Number(firstLines[startSide === 'LEFT' ? 1 : 2])
  let rangeLines = 0
  let removedLines = 0
  let started = false
  for (const row of rows) {
    if (row === '' || row.startsWith('\\')) {
      continue
    }
    if (!row.startsWith(endSign)) {
      started ||= startSideLine === originalStartLine
      startSideLine++
    }
    if (started && !row.startsWith(startSign)) {
      rangeLines++
    } else if (started && rangeLines === 0 && startSign === '-') {
      removedLines++
    }
  }
  if (rangeLines === 0) {
    return asSent
  }
  return {
    startLine: end - rangeLines + 1,
    ...(removedLines > 0 ? { removedLinesBeforeStart: removedLines } : {})
  }
}
