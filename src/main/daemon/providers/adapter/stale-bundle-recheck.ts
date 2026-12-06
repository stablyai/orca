// Long enough that a busy daemon costs one listSessions now and then; short enough that a daemon
// left over from before an update is replaced soon after its terminals and agents go idle.
export const STALE_BUNDLE_RECHECK_MS = 5 * 60_000

/**
 * A stale packaged daemon kept for its live sessions is checked again until they drain, so it is
 * replaced at its first idle moment rather than only before a new terminal (#57828). One pending
 * timer at a time; it never keeps the process alive.
 */
export class StaleBundleRecheck {
  private timer: ReturnType<typeof setTimeout> | null = null

  schedule(recheck: () => void, delayMs = STALE_BUNDLE_RECHECK_MS): void {
    if (this.timer) {
      return
    }
    this.timer = setTimeout(() => {
      this.timer = null
      recheck()
    }, delayMs)
    this.timer.unref?.()
  }

  get pending(): boolean {
    return this.timer !== null
  }

  cancel(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }
}
