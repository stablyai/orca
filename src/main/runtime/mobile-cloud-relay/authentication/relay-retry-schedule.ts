const RETRY_BASE_MS = 1_000
const RETRY_MAX_MS = 5 * 60_000

// Jitter prevents sustained outages from overloading auth/director; allow only one pending retry.
export class RelayRetrySchedule {
  private timer: ReturnType<typeof setTimeout> | null = null
  private attempt = 0
  private dueAt: number | null = null
  private notBefore = 0
  private pendingRetry: (() => void) | null = null
  private readonly settledWaiters = new Set<() => void>()

  constructor(private readonly random: () => number = Math.random) {}

  get pending(): boolean {
    return this.timer !== null
  }

  get attempts(): number {
    return this.attempt
  }

  get retryAt(): number | null {
    return this.dueAt
  }

  settled(): Promise<void> {
    return this.timer
      ? new Promise((resolve) => this.settledWaiters.add(resolve))
      : Promise.resolve()
  }

  // maxMs lowers the backoff ceiling for one attempt; Retry-After can still push past it.
  schedule(retryAfterMs: number, retry: () => void, maxMs = RETRY_MAX_MS): void {
    if (this.timer) {
      return
    }
    const exponent = Math.min(this.attempt, Math.ceil(Math.log2(RETRY_MAX_MS / RETRY_BASE_MS)))
    const capMs = Math.min(maxMs, RETRY_MAX_MS, RETRY_BASE_MS * 2 ** exponent)
    this.attempt++
    const delayMs = Math.max(Math.floor(this.random() * (capMs + 1)), retryAfterMs)
    this.dueAt = Date.now() + delayMs
    this.notBefore = Date.now() + retryAfterMs
    this.pendingRetry = retry
    this.timer = setTimeout(() => this.fire(retry), delayMs)
  }

  /** Runs the pending retry now, keeping the backoff, unless its Retry-After has not passed. */
  runNow(): boolean {
    const retry = this.pendingRetry
    if (!this.timer || !retry || Date.now() < this.notBefore) {
      return false
    }
    this.fire(retry)
    return true
  }

  private fire(retry: () => void): void {
    this.clearTimer()
    retry()
    this.settle()
  }

  reset(): void {
    this.attempt = 0
  }

  // Keeps the attempt count: a superseding reconcile still backs off from it.
  cancel(): void {
    if (this.timer) {
      this.clearTimer()
      this.settle()
    }
  }

  private clearTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer)
    }
    this.timer = null
    this.dueAt = null
    this.pendingRetry = null
  }

  private settle(): void {
    const waiters = [...this.settledWaiters]
    this.settledWaiters.clear()
    for (const resolve of waiters) {
      resolve()
    }
  }
}
