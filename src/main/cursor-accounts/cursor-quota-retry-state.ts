const pending = new Set<string>()

export function cursorQuotaRetryPending(sessionId: string): boolean {
  return pending.has(sessionId)
}

export function setCursorQuotaRetryPending(sessionId: string, waiting: boolean): void {
  if (waiting) {
    pending.add(sessionId)
  } else {
    pending.delete(sessionId)
  }
}

export function resetCursorQuotaRetryForTests(): void {
  pending.clear()
}
