// Text on the same line would break a Markdown block that opens the reply; a plain one-line reply is safe.
const NEEDS_OWN_PARAGRAPH =
  /\n|^(?: {0,3}(?:#{1,6}[ \t]|>|(?:[-+*]|\d{1,9}[.)])[ \t]|(?:-[ \t]*){3,}$|(?:\*[ \t]*){3,}$|(?:_[ \t]*){3,}$)| {4}| {0,3}\t)/

/** Strip GitHub App [bot] suffixes because @coderabbitai[bot] is literal while @coderabbitai mentions the bot. */
export function formatPRCommentMentionHandle(author: string | undefined): string {
  return (author ?? '').replace(/\[bot\]$/i, '').trim()
}

function normalizeConversationReplyBody(body: string): string {
  const withoutLeadingBlankLines = body.replace(/^(?:[ \t]*\r?\n)+/, '')
  const firstLine = withoutLeadingBlankLines.split(/\r?\n/, 1)[0]
  // Keep indentation that makes the opening line a Markdown block (e.g. 4-space code); trim plain replies.
  return NEEDS_OWN_PARAGRAPH.test(firstLine) ? withoutLeadingBlankLines.trimEnd() : body.trim()
}

export function buildPRCommentConversationReplyBody(
  author: string | undefined,
  body: string
): string {
  const normalizedBody = normalizeConversationReplyBody(body)
  const handle = formatPRCommentMentionHandle(author)
  if (!handle) {
    return normalizedBody
  }
  return `@${handle}${NEEDS_OWN_PARAGRAPH.test(normalizedBody) ? '\n\n' : ' '}${normalizedBody}`
}
