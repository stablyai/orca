import { onRestoreShown } from '../../../providers/pty/restore-priority'

export const MAX_CONCURRENT_CHECKPOINTS = 4

type AdmissionWaiter = { sessionId: string; shown: boolean; grant: () => void }

/** Bounds non-final checkpoints across sessions, warning once per stall. */
export class CheckpointAdmission {
  readonly overlayDeadlineWarned = new Set<string>()
  readonly periodicDeadlineWarned = new Set<string>()
  private readonly admitted = new Set<string>()
  private readonly denied = new Set<string>()
  private readonly waiting: AdmissionWaiter[] = []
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

  /** Waits its turn instead of being refused; false once `waitMs` ran out, with nothing admitted. */
  async admitWithin(sessionId: string, waitMs: number, shown: boolean): Promise<boolean> {
    if (this.canAdmit(sessionId, shown)) {
      this.admitted.add(sessionId)
      return true
    }
    return await new Promise<boolean>((resolve) => {
      const settle = (granted: boolean): void => {
        clearTimeout(timer)
        stopWatching()
        resolve(granted)
      }
      const waiter: AdmissionWaiter = { sessionId, shown, grant: () => settle(true) }
      const timer = setTimeout(() => {
        this.waiting.splice(this.waiting.indexOf(waiter), 1)
        settle(false)
      }, waitMs)
      timer.unref?.()
      const stopWatching = onRestoreShown(sessionId, () => {
        waiter.shown = true
        this.admitWaiting()
      })
      this.waiting.push(waiter)
    })
  }

  // A terminal on screen does not wait for hidden ones.
  private canAdmit(sessionId: string, shown: boolean): boolean {
    return !this.admitted.has(sessionId) && (shown || !this.isFull)
  }

  // Slots pass on synchronously, so a periodic checkpoint cannot take one that a waiting restore needs.
  private admitWaiting(): void {
    const nextIndex = (): number =>
      this.waiting.findIndex((waiter) => this.canAdmit(waiter.sessionId, waiter.shown))
    for (let index = nextIndex(); index !== -1; index = nextIndex()) {
      const [waiter] = this.waiting.splice(index, 1)
      this.admitted.add(waiter.sessionId)
      waiter.grant()
    }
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
      this.admitWaiting()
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
