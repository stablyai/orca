const pending = new Map<string, string>()

export function cursorQuotaRetryPending(sessionId: string): boolean {
  return pending.has(sessionId)
}

/** The prompt a resend is still finishing, so that settlement keeps the same retry budget. */
export function cursorQuotaRetryTurn(sessionId: string): string | null {
  return pending.get(sessionId) ?? null
}

export function setCursorQuotaRetryPending(sessionId: string, turnKey: string | null): void {
  if (turnKey) {
    pending.set(sessionId, turnKey)
  } else {
    pending.delete(sessionId)
  }
}

export function resetCursorQuotaRetryForTests(): void {
  pending.clear()
}
