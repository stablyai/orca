/** Strip GitHub App [bot] suffixes because @coderabbitai[bot] is literal while @coderabbitai mentions the bot. */
export function formatPRCommentMentionHandle(author: string | undefined): string {
  return (author ?? '').replace(/\[bot\]$/i, '').trim()
}

export function buildPRCommentConversationReplyBody(
  author: string | undefined,
  body: string
): string {
  const handle = formatPRCommentMentionHandle(author)
  return handle ? `@${handle} ${body}` : body
}
