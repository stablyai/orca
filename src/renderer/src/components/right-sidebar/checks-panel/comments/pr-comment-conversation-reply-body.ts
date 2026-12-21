// Text on the same line would break a Markdown block that opens the reply; a plain one-line reply is safe.
const NEEDS_OWN_PARAGRAPH = /\n|^(?:#{1,6}|[>*+-]|\d{1,9}[.)])[ \t]/

/** Strip GitHub App [bot] suffixes because @coderabbitai[bot] is literal while @coderabbitai mentions the bot. */
export function formatPRCommentMentionHandle(author: string | undefined): string {
  return (author ?? '').replace(/\[bot\]$/i, '').trim()
}

export function buildPRCommentConversationReplyBody(
  author: string | undefined,
  body: string
): string {
  const handle = formatPRCommentMentionHandle(author)
  if (!handle) {
    return body
  }
  return `@${handle}${NEEDS_OWN_PARAGRAPH.test(body) ? '\n\n' : ' '}${body}`
}
