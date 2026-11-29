import { CONNECTOR_MAX_RETRY_AFTER_MS, type ConnectorFailure } from './connector-cloud-request'

/** Retry deadlines for prepared answers within one transport generation. */
export class ConnectorPreparedRetry<T> {
  private readonly deadlines = new Map<T, number>()
  private timer: ReturnType<typeof setTimeout> | undefined
  private nextAt = Infinity
  private attempts = 0

  constructor(private readonly wake: () => void) {}

  get size(): number {
    return this.deadlines.size
  }

  has(item: T): boolean {
    return this.deadlines.has(item)
  }

  defer(items: readonly T[], failure?: ConnectorFailure): void {
    const backoff = Math.min(30_000 * 2 ** this.attempts, CONNECTOR_MAX_RETRY_AFTER_MS)
    const retryAfter = Math.min(failure?.retryAfterMs ?? 0, CONNECTOR_MAX_RETRY_AFTER_MS)
    const retryAt = performance.now() + Math.max(backoff, retryAfter)
    let earliest = this.nextAt
    for (const item of items) {
      const deadline = Math.max(retryAt, this.deadlines.get(item) ?? 0)
      this.deadlines.set(item, deadline)
      earliest = Math.min(earliest, deadline)
    }
    if (earliest < this.nextAt) {
      this.schedule(earliest)
    }
  }

  reset(): void {
    this.deadlines.clear()
    this.attempts = 0
    this.schedule(Infinity)
  }

  private schedule(retryAt: number): void {
    clearTimeout(this.timer)
    this.timer = undefined
    this.nextAt = retryAt
    if (retryAt === Infinity) {
      return
    }
    this.timer = setTimeout(
      () => {
        const now = performance.now()
        let next = Infinity
        let released = false
        for (const [item, deadline] of this.deadlines) {
          if (deadline <= now) {
            this.deadlines.delete(item)
            released = true
          } else {
            next = Math.min(next, deadline)
          }
        }
        this.schedule(next)
        if (released) {
          this.attempts++
          this.wake()
        }
      },
      Math.max(0, Math.ceil(retryAt - performance.now()))
    )
    this.timer.unref?.()
  }
}
