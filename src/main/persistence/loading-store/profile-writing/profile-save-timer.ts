type SaveTimerKind = 'layout' | 'default'

/** The one timer that turns unsaved edits into a scheduled save. */
export class ProfileSaveTimer {
  private handle: ReturnType<typeof setTimeout> | null = null
  private kind: SaveTimerKind | null = null
  private retrying = false
  /** When the oldest edit still waiting for a save arrived; bounds how long new edits may defer it. */
  private waitingSince: number | null = null

  get isArmed(): boolean {
    return this.handle !== null
  }

  get isLayoutSaveArmed(): boolean {
    return this.handle !== null && this.kind === 'layout'
  }

  get isRetryArmed(): boolean {
    return this.handle !== null && this.retrying
  }

  /** Saves once edits pause for `quietMs`, and at the latest `maxWaitMs` after the first of them. */
  debounce(
    kind: SaveTimerKind,
    wait: { quietMs: number; maxWaitMs: number },
    save: () => void
  ): void {
    const now = Date.now()
    this.waitingSince ??= now
    const untilMaxWait = Math.max(0, this.waitingSince + wait.maxWaitMs - now)
    this.arm(kind, Math.min(wait.quietMs, untilMaxWait), save)
  }

  retryAfter(kind: SaveTimerKind, delayMs: number, save: () => void): void {
    this.waitingSince ??= Date.now()
    this.arm(kind, delayMs, save)
    this.retrying = true
  }

  /** Cancels the timer, but a later edit still counts its longest wait from the first unsaved one. */
  stop(): void {
    if (this.handle) {
      clearTimeout(this.handle)
      this.handle = null
    }
    this.kind = null
    this.retrying = false
  }

  /** Cancels the timer because its edits were saved, or are being saved now. */
  settle(): void {
    this.stop()
    this.waitingSince = null
  }

  private arm(kind: SaveTimerKind, delayMs: number, save: () => void): void {
    this.stop()
    this.kind = kind
    this.handle = setTimeout(() => {
      this.handle = null
      this.settle()
      save()
    }, delayMs)
  }
}
