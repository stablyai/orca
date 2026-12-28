// Track ACP lane backpressure retry scheduling and notify out-of-band producers to pause/resume.

const BACKPRESSURE_RETRY_MS = 250

export class AcpLaneBackpressure {
  private readonly listeners = new Set<(backpressured: boolean) => void>()
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private backpressured = false
  private closed = false

  get isBackpressured(): boolean {
    return this.backpressured
  }

  onChange(listener: (backpressured: boolean) => void): () => void {
    if (!this.closed) {
      this.listeners.add(listener)
    }
    return () => {
      this.listeners.delete(listener)
    }
  }

  scheduleRetry(retry: () => void): void {
    if (this.closed) {
      return
    }
    this.set(true)
    this.clearRetry()
    this.retryTimer = setTimeout(retry, BACKPRESSURE_RETRY_MS)
  }

  clearRetry(): void {
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer)
      this.retryTimer = null
    }
  }

  clearBackpressure(): void {
    this.set(false)
  }

  close(): void {
    this.closed = true
    this.clearRetry()
    this.backpressured = false
    this.listeners.clear()
  }

  private set(next: boolean): void {
    if (next === this.backpressured) {
      return
    }
    this.backpressured = next
    for (const listener of this.listeners) {
      listener(next)
    }
  }
}
