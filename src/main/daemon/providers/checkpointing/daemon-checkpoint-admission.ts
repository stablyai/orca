export const MAX_CONCURRENT_CHECKPOINTS = 4

/** Bounds non-final checkpoints across sessions, warning once per stall. */
export class CheckpointAdmission {
  readonly overlayDeadlineWarned = new Set<string>()
  readonly periodicDeadlineWarned = new Set<string>()
  private readonly admitted = new Set<string>()
  private readonly denied = new Set<string>()
  private globalWarningActive = false

  get isFull(): boolean {
    return this.admitted.size >= MAX_CONCURRENT_CHECKPOINTS
  }

  tryAdmit(sessionId: string): boolean {
    if (this.admitted.has(sessionId)) {
      if (!this.denied.has(sessionId)) {
        this.denied.add(sessionId)
        console.warn('[history] non-final checkpoint already in flight:', sessionId)
      }
      return false
    }
    if (this.isFull) {
      this.reportGlobalDenial(sessionId)
      return false
    }
    this.denied.delete(sessionId)
    this.admitted.add(sessionId)
    return true
  }

  reportGlobalDenial(sessionId: string): void {
    if (!this.globalWarningActive) {
      this.globalWarningActive = true
      console.warn('[history] non-final checkpoint global admission limit reached:', sessionId)
    }
  }

  release(sessionId: string): void {
    if (this.admitted.delete(sessionId)) {
      this.denied.delete(sessionId)
      this.globalWarningActive = false
    }
  }

  forgetWarnings(sessionId: string): void {
    this.overlayDeadlineWarned.delete(sessionId)
    this.periodicDeadlineWarned.delete(sessionId)
    this.denied.delete(sessionId)
  }

  clearWarnings(): void {
    this.overlayDeadlineWarned.clear()
    this.periodicDeadlineWarned.clear()
    this.denied.clear()
  }
}
