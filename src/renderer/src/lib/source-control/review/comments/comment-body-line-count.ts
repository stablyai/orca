export const COMMENT_BODY_LAYOUT_MAX_LINES = 80

export function getCommentBodyLayoutLineCount(body: string): number {
  let lineCount = 1
  let searchFrom = 0
  while (lineCount < COMMENT_BODY_LAYOUT_MAX_LINES) {
    // Jump newline to newline: a long first line costs one native scan, not a per-character budget that undercounts lines past it.
    const newline = body.indexOf('\n', searchFrom)
    if (newline === -1) {
      break
    }
    lineCount += 1
    searchFrom = newline + 1
  }
  return lineCount
}
