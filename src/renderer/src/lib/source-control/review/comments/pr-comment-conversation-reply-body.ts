import {
  commentBodyKeepingBlockIndent,
  MARKDOWN_BLOCK_OPENING_PATTERN
} from '#shared/github/comments/comment-body-indent'

export { commentBodyKeepingBlockIndent }

/** Strip GitHub App [bot] suffixes because @coderabbitai[bot] is literal while @coderabbitai mentions the bot. */
function formatPRCommentMentionHandle(author: string | undefined): string {
  return (author ?? '').replace(/\[bot\]$/i, '').trim()
}

export function buildPRCommentConversationReplyBody(
  author: string | undefined,
  body: string
): string {
  const normalizedBody = commentBodyKeepingBlockIndent(body)
  const handle = formatPRCommentMentionHandle(author)
  if (!handle) {
    return normalizedBody
  }
  return `@${handle}${MARKDOWN_BLOCK_OPENING_PATTERN.test(normalizedBody) ? '\n\n' : ' '}${normalizedBody}`
}
