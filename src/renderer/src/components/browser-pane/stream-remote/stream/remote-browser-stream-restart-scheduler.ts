import type { RemoteBrowserStreamMessage } from './remote-browser-stream-status'

export const REMOTE_BROWSER_STREAM_RESTART_DELAYS_MS: readonly number[] = [
  500, 1_000, 2_000, 4_000, 8_000
]

type Restart = { run: () => Promise<void>; transport: boolean; notice: RemoteBrowserStreamMessage }

export class RemoteBrowserStreamRestartScheduler {
  private attempt = 0
  private boundedAttempts = 0
  private timer: ReturnType<typeof setTimeout> | null = null
  private generation = 0
  private inFlightGeneration: number | null = null
  private queuedRun: Restart | null = null
  private advance: (() => void) | null = null

  constructor(private readonly onBudgetExhausted: (notice: RemoteBrowserStreamMessage) => void) {}

  schedule(next: Restart): void {
    if (this.timer !== null) {
      return
    }
    if (this.inFlightGeneration === this.generation) {
      this.queuedRun = next
      return
    }
    const delays = REMOTE_BROWSER_STREAM_RESTART_DELAYS_MS
    if (!next.transport && this.boundedAttempts++ >= delays.length) {
      this.onBudgetExhausted(next.notice)
      return
    }
    const delay = delays[Math.min(this.attempt++, delays.length - 1)]!
    const generation = this.generation
    const start = (): void => {
      if (generation !== this.generation) {
        return
      }
      this.timer = null
      this.advance = null
      this.inFlightGeneration = generation
      void next.run().finally(() => {
        if (generation !== this.generation) {
          return
        }
        this.inFlightGeneration = null
        const queued = this.queuedRun
        this.queuedRun = null
        if (queued) {
          this.schedule(queued)
        }
      })
    }
    this.advance = next.transport ? start : null
    this.timer = setTimeout(start, delay)
  }

  contactRegained(): void {
    if (this.timer !== null && this.advance) {
      clearTimeout(this.timer)
      this.advance()
    }
  }

  reset(): void {
    this.attempt = 0
    this.boundedAttempts = 0
  }

  cancel(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer)
      this.timer = null
    }
    this.advance = null
    this.queuedRun = null
    this.generation += 1
    this.reset()
  }
}
