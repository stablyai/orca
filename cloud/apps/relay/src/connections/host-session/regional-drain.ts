// The one regional rehome attempt that told this host to leave, and its deadline.
export class RegionalDrain {
  private acceptedAttemptId: string | null = null
  private expiresAt: number | null = null
  private closeTimer: ReturnType<typeof setTimeout> | null = null

  get attemptId(): string | null {
    return this.acceptedAttemptId
  }

  accept(attemptId: string, expiresAt: number): void {
    this.acceptedAttemptId = attemptId
    this.expiresAt = expiresAt
  }

  remainingMs(now: () => number): number {
    return Math.max(0, (this.expiresAt ?? now()) - now())
  }

  scheduleClose(close: () => void, graceMs: number): void {
    this.closeTimer = setTimeout(close, graceMs)
  }

  cancelClose(): void {
    if (this.closeTimer) {
      clearTimeout(this.closeTimer)
    }
    this.closeTimer = null
  }
}
