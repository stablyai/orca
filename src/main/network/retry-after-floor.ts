/**
 * The earliest moment a server allows the next request, kept on two clocks: it has passed once either
 * says so. The wall clock counts time asleep where the monotonic one may not; the monotonic one keeps
 * a wall clock set back from extending the wait.
 */
export class RetryAfterFloor {
  private wallDueAt = 0
  private monotonicDueAt = 0

  /** Milliseconds left; 0 once it has passed. */
  remainingMs(): number {
    // Whole milliseconds, so a timer never fires just short of the monotonic deadline.
    const monotonicMs = Math.ceil(this.monotonicDueAt - performance.now())
    return Math.max(0, Math.min(this.wallDueAt - Date.now(), monotonicMs))
  }

  /** Starts over at `ms` from now. */
  set(ms: number): void {
    this.wallDueAt = Date.now() + ms
    this.monotonicDueAt = performance.now() + ms
  }

  /** Moves it to `ms` from now, never earlier. */
  extend(ms: number): void {
    if (ms > this.remainingMs()) {
      this.set(ms)
    }
  }

  clear(): void {
    this.wallDueAt = 0
    this.monotonicDueAt = 0
  }
}
