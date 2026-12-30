export const COMMENT_BODY_LAYOUT_MAX_LINES = 80

export function getCommentBodyLayoutLineCount(body: string): number {
  let lineCount = 1
  let newline = body.indexOf('\n')
  // Jump newline to newline: a long first line costs one native scan, not a per-character budget that undercounts lines past it.
  while (newline !== -1 && lineCount < COMMENT_BODY_LAYOUT_MAX_LINES) {
    lineCount += 1
    newline = body.indexOf('\n', newline + 1)
  }
  return lineCount
}
