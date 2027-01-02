/** Trailing characters shown for a session ID, in the style of a short Git hash. */
export const SHORT_SESSION_ID_LENGTH = 8

/**
 * Shortens a session ID for display. Codex IDs are UUIDv7, so their leading characters
 * encode creation time and can match across sessions created close together; the trailing
 * characters are the ones that tell those sessions apart.
 */
export function shortSessionId(sessionId: string): string {
  return sessionId.slice(-SHORT_SESSION_ID_LENGTH)
}
