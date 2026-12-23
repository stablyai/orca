import { delayUnlessAborted } from '../../../shared/concurrency/abort-aware-delay'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { AcpAgentError } from '../transport/acp-errors'
import type { PromptResponse, SessionUpdate } from '../generated/acp-protocol.generated'
import type { AcpSessionEvent } from './acp-session-events'

const AGENT_OUTPUT: ReadonlySet<SessionUpdate['sessionUpdate']> = new Set([
  'agent_message_chunk',
  'agent_thought_chunk',
  'tool_call',
  'tool_call_update'
])

const PAUSED_TURN_POLL_MS = 500
/** Why a waiting prompt was aborted when the person stopped, rather than for a newer message. */
const STOPPED = Symbol('stopped')
/** The answer to a prompt cancelled before the agent ran it: every attempt that left was refused. */
export const ACP_UNSENT_PROMPT: PromptResponse = Object.freeze({ stopReason: 'cancelled' })

const cancelledRefusals = new WeakMap<PromptResponse, AcpAgentError>()

/** Only local cancellation during backoff proves the agent never took the prompt. */
export function cancelledAcpPromptRefusal(result: PromptResponse): AcpAgentError | undefined {
  return cancelledRefusals.get(result)
}

/** An agent whose own work is paused for a waiting prompt. */
export type AcpPausedWork = {
  /** Whether the turn it was in has ended. */
  idle: () => Promise<boolean>
  /** Lets the work go on once the next turn ends. */
  resume: () => Promise<unknown>
}

export type AcpPromptBusyWait = {
  error: AcpAgentError
  delayMs: number
}

export type AcpPromptRequestObserver = {
  /** Called each time a busy refusal schedules a backoff wait. */
  onBusyWait?: (wait: AcpPromptBusyWait) => void
  /** Called once per shown wait: on output during a retry, or when the prompt ends or cancels. */
  onBusyClear?: () => void
  /** Called just before the prompt is written to the wire, after any wait for room. */
  onBeforeSend?: () => void
}

/** Retain logical prompts; only an explicit busy refusal permits another wire attempt. */
export class AcpPromptRequest {
  private readonly active = new Set<AbortController>()
  /** Attempts a person's Stop reached, even if another cancel set the abort reason first. */
  private readonly stopped = new WeakSet<AbortController>()
  /** Clears the shown wait of each retry that is on the wire and unanswered. */
  private readonly unansweredRetries = new Set<() => void>()
  private closedWith?: Error
  private waitingCount = 0
  private refused = false
  private paused: AcpPausedWork | null = null
  /** The resume the agent has not answered yet; undefined once answered, refused or lost. */
  private resuming?: Promise<void>
  private settling: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly busy: ((error: AcpAgentError) => boolean) | undefined,
    private readonly concurrent = false
  ) {}

  /** Pauses the agent's own work for a prompt, before it is sent and after a refusal; undefined
   *  when it has none to pause. */
  makeRoom?: () => Promise<AcpPausedWork | undefined>

  get waitingToRetry(): boolean {
    return this.waitingCount > 0
  }

  /** Where the running prompt stands after a busy refusal; undefined before one. */
  get retry(): 'waiting' | 'sent' | undefined {
    return this.waitingCount > 0 ? 'waiting' : this.refused ? 'sent' : undefined
  }

  /** Lets paused work go on for `active`'s message; a person's Stop leaves it paused. */
  private async resume(paused: AcpPausedWork, active: AbortController): Promise<void> {
    this.paused = null
    if (active.signal.reason === STOPPED || this.stopped.has(active)) {
      return
    }
    const sent = paused.resume().then(
      () => undefined,
      (error: unknown) => {
        console.warn('[acp] the agent did not resume the work paused for a message', error)
      }
    )
    this.resuming = sent
    try {
      await sent
    } finally {
      if (this.resuming === sent) {
        this.resuming = undefined
      }
    }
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

  willRetry(error: unknown): boolean {
    return this.busyRefusal(error) !== undefined
  }

  /** Ends a prompt still waiting for room, so the work paused for it goes on while the agent can
   *  still hear; undefined when none waits for room and no resume is already on its way. */
  withdraw(): Promise<unknown> | undefined {
    if (!this.makeRoom) {
      return undefined
    }
    if (this.waitingCount === 0) {
      // A cancel already sent the resume; a close waits for its answer before ending the session.
      return this.resuming
    }
    this.cancel()
    return this.settling.then(() => this.resuming)
  }

  run(
    request: (release: () => void) => Promise<PromptResponse>,
    observer?: AcpPromptRequestObserver
  ): Promise<PromptResponse> {
    const answer = this.attempt(request, observer)
    this.settling = answer.catch(() => undefined)
    return answer
  }

  private async attempt(
    request: (release: () => void) => Promise<PromptResponse>,
    observer?: AcpPromptRequestObserver
  ): Promise<PromptResponse> {
    if (!this.concurrent && this.active.size > 0) {
      throw new Error('ACP prompt already in progress')
    }
    const active = new AbortController()
    this.active.add(active)
    this.refused = false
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
      let refusal: AcpAgentError | undefined
      if (this.makeRoom) {
        // Sent into the agent's own work, a Stop could not tell whether the agent took it.
        setWaiting(true)
        this.paused = (await this.makeRoom().catch(() => undefined)) ?? null
        this.refused = this.paused !== null
      }
      for (;;) {
        const { paused } = this
        if (paused) {
          const waits = !this.closedWith && !active.signal.aborted
          // Resumed any earlier, the end of the turn it was in would start the next one.
          if (
            waits &&
            !(await waitForPromiseWithSignal(paused.idle(), active.signal).catch(() => true))
          ) {
            await delayUnlessAborted(PAUSED_TURN_POLL_MS, active.signal)
            continue
          }
          // Resumed any later, a short prompt could end first, and nothing would start it again.
          const resumed = this.resume(paused, active)
          // One that will not leave settles now: a quit closes the chat before the agent answers.
          if (!this.closedWith && !active.signal.aborted) {
            await resumed
          }
        }
        if (this.closedWith) {
          // Never taken, it waits as any send the agent did not run, not as a turn that failed.
          if (this.makeRoom && waiting) {
            return ACP_UNSENT_PROMPT
          }
          throw this.closedWith
        }
        if (active.signal.aborted) {
          if (this.makeRoom) {
            return ACP_UNSENT_PROMPT
          }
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
          observer?.onBeforeSend?.()
          return await request(release)
        } catch (error) {
          const busy = this.busyRefusal(error)
          if (!busy) {
            throw error
          }
          this.unansweredRetries.delete(clearBusyWait)
          refusal = busy
        }
        if (active.signal.aborted) {
          continue
        }
        this.refused = true
        setWaiting(true)
        heldByBusy = true
        observer?.onBusyWait?.({ error: refusal, delayMs })
        if (this.makeRoom && !this.paused && !active.signal.aborted) {
          this.paused = (await this.makeRoom().catch(() => undefined)) ?? null
        }
        await delayUnlessAborted(this.paused ? PAUSED_TURN_POLL_MS : delayMs, active.signal)
        delayMs = Math.min(delayMs * 2, 5_000)
      }
    } finally {
      release()
      if (this.paused) {
        void this.resume(this.paused, active)
      }
    }
  }

  /** A person's Stop: waiting messages go, and work paused for one stays paused. Resolves once a
   *  resume already sent is answered. */
  stop(): Promise<void> {
    for (const active of this.active) {
      this.stopped.add(active)
      active.abort(STOPPED)
    }
    return this.resuming ?? Promise.resolve()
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
