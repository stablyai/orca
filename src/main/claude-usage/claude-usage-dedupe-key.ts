import { extractString } from '#shared/text/trimmed-string'

/** One key per Claude response, shared by Stats & Usage and the session scanner so both count it once. */
export function buildClaudeUsageDedupeKey(parsed: {
  uuid?: unknown
  requestId?: unknown
  message?: { id?: unknown } | null
}): string | null {
  const messageId = extractString(parsed.message?.id)
  if (messageId) {
    const requestId = extractString(parsed.requestId)
    return requestId ? `${messageId}:${requestId}` : `msg:${messageId}`
  }
  const uuid = extractString(parsed.uuid)
  return uuid ? `uuid:${uuid}` : null
}
