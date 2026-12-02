const launched = new Map<string, string>()

/** The login a Cursor chat's process was started with. Null clears a stale note. */
export function noteCursorSessionLogin(sessionId: string, accountId: string | null): void {
  if (accountId) {
    launched.set(sessionId, accountId)
    return
  }
  launched.delete(sessionId)
}

export function cursorSessionLogin(sessionId: string): string | null {
  return launched.get(sessionId) ?? null
}

export function forgetCursorSessionLogin(sessionId: string): void {
  launched.delete(sessionId)
}

export function resetCursorSessionLoginsForTests(): void {
  launched.clear()
}
