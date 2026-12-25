import { delayUnlessAborted } from '../../../shared/concurrency/abort-aware-delay'
import { AcpAgentError } from '../transport/acp-errors'
import type { PromptResponse, SessionUpdate } from '../generated/acp-protocol.generated'
import type { AcpSessionEvent } from './acp-session-events'

const AGENT_OUTPUT: ReadonlySet<SessionUpdate['sessionUpdate']> = new Set([
  'agent_message_chunk',
  'agent_thought_chunk',
  'tool_call',
  'tool_call_update'
])

const cancelledRefusals = new WeakMap<PromptResponse, AcpAgentError>()

/** Only local cancellation during backoff proves the agent never took the prompt. */
export function cancelledAcpPromptRefusal(result: PromptResponse): AcpAgentError | undefined {
  return cancelledRefusals.get(result)
}

export type AcpPromptBusyWait = {
  error: AcpAgentError
  delayMs: number
  attempt: number
}

export type AcpPromptRequestObserver = {
  /** Called each time a busy refusal schedules a backoff wait. */
  onBusyWait?: (wait: AcpPromptBusyWait) => void
  /** Called once per shown wait: on output during a retry, or when the prompt ends or cancels. */
  onBusyClear?: () => void
}

/** Retain logical prompts; only an explicit busy refusal permits another wire attempt. */
export class AcpPromptRequest {
  private readonly active = new Set<AbortController>()
  /** Clears the shown wait of each retry that is on the wire and unanswered. */
  private readonly unansweredRetries = new Set<() => void>()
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
    return this.busyRefusal(error) !== undefined
  }

  /** A busy agent refuses at once, so output while a retry is unanswered means it stopped refusing. */
  observe(event: AcpSessionEvent, sessionId: string | undefined): void {
    if (
      this.unansweredRetries.size === 0 ||
      event.kind !== 'known' ||
      event.notification.sessionId !== sessionId ||
      !AGENT_OUTPUT.has(event.notification.update.sessionUpdate)
    ) {
      return
    }
    for (const clearBusyWait of this.unansweredRetries) {
      clearBusyWait()
    }
  }

  private busyRefusal(error: unknown): AcpAgentError | undefined {
    return error instanceof AcpAgentError && this.busy?.(error) === true ? error : undefined
  }

  async run(
    request: (release: () => void) => Promise<PromptResponse>,
    observer?: AcpPromptRequestObserver
  ): Promise<PromptResponse> {
    if (!this.concurrent && this.active.size > 0) {
      throw new Error('ACP prompt already in progress')
    }
    const active = new AbortController()
    this.active.add(active)
    let waiting = false
    let heldByBusy = false
    const setWaiting = (next: boolean): void => {
      if (waiting === next) {
        return
      }
      waiting = next
      this.waitingCount += next ? 1 : -1
    }
    const clearBusyWait = (): void => {
      this.unansweredRetries.delete(clearBusyWait)
      if (!heldByBusy) {
        return
      }
      heldByBusy = false
      observer?.onBusyClear?.()
    }
    // Clear an active busy-wait immediately on Stop/replacement/close even if a retry RPC is still pending.
    active.signal.addEventListener('abort', clearBusyWait, { once: true })
    // Synchronously release before a caller's received callback starts the next prompt.
    const release = (): void => {
      active.signal.removeEventListener('abort', clearBusyWait)
      setWaiting(false)
      this.active.delete(active)
      clearBusyWait()
    }
    try {
      let delayMs = 1_000
      let attempt = 0
      let refusal: AcpAgentError | undefined
      for (;;) {
        if (this.closedWith) {
          throw this.closedWith
        }
        if (active.signal.aborted) {
          const result: PromptResponse = { stopReason: 'cancelled' }
          if (refusal) {
            cancelledRefusals.set(result, refusal)
          }
          return result
        }
        try {
          setWaiting(false)
          if (heldByBusy) {
            this.unansweredRetries.add(clearBusyWait)
          }
          return await request(release)
        } catch (error) {
          const busy = this.busyRefusal(error)
          if (!busy) {
            throw error
          }
          this.unansweredRetries.delete(clearBusyWait)
          refusal = busy
          attempt += 1
        }
        if (active.signal.aborted) {
          continue
        }
        setWaiting(true)
        heldByBusy = true
        observer?.onBusyWait?.({ error: refusal, delayMs, attempt })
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
