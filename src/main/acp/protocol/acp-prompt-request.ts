import { delayUnlessAborted } from '../../../shared/concurrency/abort-aware-delay'
import { AcpAgentError, acpErrorDataWords } from '../transport/acp-errors'
import type { PromptResponse } from '../generated/acp-protocol.generated'

const BUSY_TURN_MESSAGE = /another turn is already in progress/i

function sessionBusy(error: unknown): boolean {
  if (!(error instanceof AcpAgentError)) {
    return false
  }
  if (
    error.code === -32003 &&
    typeof error.data === 'object' &&
    error.data !== null &&
    'reason' in error.data &&
    error.data.reason === 'session_busy'
  ) {
    return true
  }
  // Kimi raises -32600 when a background task notification spawns an internal turn right after end_turn.
  if (error.code === -32600) {
    if (BUSY_TURN_MESSAGE.test(error.message)) {
      return true
    }
    const detail = acpErrorDataWords(error.data)
    return detail !== undefined && BUSY_TURN_MESSAGE.test(detail)
  }
  return false
}

/** Retain logical prompts; only an explicit busy refusal permits another wire attempt. */
export class AcpPromptRequest {
  private readonly active = new Set<AbortController>()
  private closedWith?: Error
  private waitingCount = 0

  constructor(
    private readonly retryBusy: boolean,
    private readonly concurrent = false
  ) {}

  get waitingToRetry(): boolean {
    return this.waitingCount > 0
  }

  willRetry(error: unknown): boolean {
    return this.retryBusy && sessionBusy(error)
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
          if (!this.retryBusy || !sessionBusy(error)) {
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
