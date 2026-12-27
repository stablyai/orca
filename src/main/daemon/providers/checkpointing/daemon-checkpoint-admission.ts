export const MAX_CONCURRENT_CHECKPOINTS = 4

/** Bounds non-final checkpoints across sessions, warning once per stall. */
export class CheckpointAdmission {
  readonly overlayDeadlineWarned = new Set<string>()
  readonly periodicDeadlineWarned = new Set<string>()
  private readonly admitted = new Set<string>()
  private readonly denied = new Set<string>()
  private globalWarningActive = false
  private readonly waiting = new Map<string, (admitted: boolean) => void>()
  /** Sessions being closed, counted because closes can overlap. */
  private readonly closing = new Map<string, number>()
  // Set when a wait ran out; later callers skip the wait until the next slot opens.
  private waitRanOut = false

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

  /** Waits its turn when every slot is busy; false once the time is up or the wait is stopped. */
  async admitWithin(sessionId: string, waitMs: number): Promise<boolean> {
    // Its own unfinished save would refuse it when its turn came, and a second wait would drop the first.
    const alreadyHeld = this.admitted.has(sessionId) || this.waiting.has(sessionId)
    if (!this.isFull || this.waitRanOut || alreadyHeld || this.closing.has(sessionId)) {
      return this.tryAdmit(sessionId)
    }
    const { promise, resolve } = Promise.withResolvers<boolean>()
    const timer = setTimeout(() => {
      this.waitRanOut = true
      this.reportGlobalDenial(sessionId)
      this.stopWaiting(sessionId)
    }, waitMs)
    timer.unref?.()
    this.waiting.set(sessionId, (admitted) => {
      clearTimeout(timer)
      this.waiting.delete(sessionId)
      resolve(admitted)
    })
    return await promise
  }

  /** Runs a close: ends its session's wait and lets no new one start until the close is done. */
  async closeWithoutWaiting<T>(sessionId: string, close: () => Promise<T>): Promise<T> {
    this.closing.set(sessionId, (this.closing.get(sessionId) ?? 0) + 1)
    this.stopWaiting(sessionId)
    try {
      return await close()
    } finally {
      const others = this.closing.get(sessionId)! - 1
      if (others > 0) {
        this.closing.set(sessionId, others)
      } else {
        this.closing.delete(sessionId)
      }
    }
  }

  stopWaiting(sessionId: string): void {
    this.waiting.get(sessionId)?.(false)
  }

  stopAllWaiting(): void {
    this.waiting.forEach((settle) => settle(false))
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
      this.waitRanOut = false
      // Handing the slot over at once keeps a later caller from taking it first.
      const [next] = this.waiting
      if (next) {
        const [waitingSessionId, settle] = next
        settle(this.tryAdmit(waitingSessionId))
      }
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
