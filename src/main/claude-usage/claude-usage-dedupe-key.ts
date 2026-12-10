/** One key per Claude response, shared by Stats & Usage and the session scanner so both count it once. */
export function buildClaudeUsageDedupeKey(parsed: {
  uuid?: string | null
  requestId?: string | null
  message?: { id?: string | null } | null
}): string | null {
  const messageId = parsed.message?.id?.trim()
  const requestId = parsed.requestId?.trim()
  if (messageId && requestId) {
    return `${messageId}:${requestId}`
  }
  if (messageId) {
    return `msg:${messageId}`
  }
  const uuid = parsed.uuid?.trim()
  if (uuid) {
    return `uuid:${uuid}`
  }
  return null
}
