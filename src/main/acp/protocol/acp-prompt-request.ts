import { delayUnlessAborted } from '../../../shared/concurrency/abort-aware-delay'
import { AcpAgentError } from '../transport/acp-errors'
import type { PromptResponse } from '../generated/acp-protocol.generated'

// Retain logical prompts; only an explicit busy refusal permits another wire attempt.
const BUSY_RETRY_BOUND_MS = 30_000

export class AcpPromptRequest {
  private readonly active = new Set<AbortController>()
  private closedWith?: Error
  private waitingCount = 0

  constructor(
    private readonly busy: ((error: AcpAgentError) => boolean) | undefined,
    private readonly concurrent = false
  ) {}

  get waitingToRetry(): boolean {
    return this.waitingCount > 0
  }

  willRetry(error: unknown): boolean {
    return error instanceof AcpAgentError && this.busy?.(error) === true
  }

  async run(request: (release: () => void) => Promise<PromptResponse>): Promise<PromptResponse> {
    if (!this.concurrent && this.active.size > 0) {
      throw new Error('ACP prompt already in progress')
    }
    const active = new AbortController()
    this.active.add(active)
    let waiting = false
    const setWaiting = (next: boolean): void => {
      if (waiting === next) {
        return
      }
      waiting = next
      this.waitingCount += next ? 1 : -1
    }
    // Synchronously release before a caller's received callback starts the next prompt.
    const release = (): void => {
      setWaiting(false)
      this.active.delete(active)
    }
    try {
      let delayMs = 1_000
      let busySince: number | undefined
      for (;;) {
        if (this.closedWith) {
          throw this.closedWith
        }
        if (active.signal.aborted) {
          return { stopReason: 'cancelled' }
        }
        try {
          setWaiting(false)
          return await request(release)
        } catch (error) {
          if (!this.willRetry(error)) {
            throw error
          }
          // An agent refusing every retry is stuck; surface it instead of waiting forever.
          const now = Date.now()
          busySince ??= now
          if (now - busySince >= BUSY_RETRY_BOUND_MS) {
            throw error
          }
        }
        setWaiting(true)
        await delayUnlessAborted(delayMs, active.signal)
        delayMs = Math.min(delayMs * 2, 5_000)
      }
    } finally {
      release()
    }
  }

  cancel(): void {
    for (const active of this.active) {
      active.abort()
    }
  }

  close(error: Error): void {
    this.closedWith = error
    this.cancel()
  }
}
