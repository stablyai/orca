import { randomUUID } from 'node:crypto'
import { delayUnlessAborted } from '../../../shared/concurrency/abort-aware-delay'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { AcpAgentError } from '../transport/acp-errors'
import type { PromptResponse, SessionUpdate } from '../generated/acp-protocol.generated'
import type { AcpSessionEvent } from './acp-session-events'
import type { AcpExtensionRequest } from './acp-session-runtime-options'
import type {
  AgentGoalStopEvidence,
  AgentJournalGoalStopRecovery
} from '#shared/agent-session/journal/agent-journal-status-item-fields'

const AGENT_OUTPUT: ReadonlySet<SessionUpdate['sessionUpdate']> = new Set([
  'agent_message_chunk',
  'agent_thought_chunk',
  'tool_call',
  'tool_call_update'
])

const PAUSED_TURN_POLL_MS = 500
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
  /** Lets the work go on once the next turn ends. Check mayResume after any preflight awaits. */
  resume: (mayResume: () => boolean) => Promise<unknown>
  /** Confirm the exact work paused for this prompt is still stopped, without operating on it. */
  confirmStopped: (request: AcpExtensionRequest) => Promise<boolean>
  evidence?: AgentGoalStopEvidence
}

export type AcpGoalStopRecovery = Omit<AgentJournalGoalStopRecovery, 'fence'>

/** No prompt was written: the agent's own work could not be prepared for it. */
export class AcpPromptPreparationError extends Error {}

export class AcpPromptRestorationError extends AcpPromptPreparationError {
  readonly recovery: AcpGoalStopRecovery

  constructor(message: string, options?: ErrorOptions, recovery?: AcpGoalStopRecovery) {
    super(message, options)
    this.recovery = recovery ?? { id: randomUUID() }
  }

  get recoveryId(): string {
    return this.recovery.id
  }
}

/** A pause was sent, but its result does not prove we own the stopped work. */
export class AcpPromptPauseUnconfirmedError extends AcpPromptRestorationError {
  constructor(
    readonly work: AcpPausedWork,
    cause: unknown
  ) {
    super(
      'The agent did not confirm that it paused its work for this message. It may still be paused.',
      { cause },
      recoveryForWork(work)
    )
  }
}

function recoveryForWork({ evidence }: AcpPausedWork): AcpGoalStopRecovery {
  return { id: randomUUID(), ...(evidence ? { evidence } : {}) }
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
  private pausedOwner?: AbortController
  /** The resume the agent has not answered yet; undefined once answered, refused or lost. */
  private resuming?: Promise<void>
  private restoring?: AbortController
  private restorationClosed = false
  private restorationFailure?: {
    error: AcpPromptRestorationError
    confirmStopped: AcpPausedWork['confirmStopped']
  }
  private reportRecovery?: (recovery: AcpGoalStopRecovery) => void
  private settling: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly busy: ((error: AcpAgentError) => boolean) | undefined,
    private readonly concurrent = false
  ) {}

  /** Pauses the agent's own work for a prompt, before it is sent and after a refusal; undefined
   *  when it has none to pause. */
  makeRoom?: (mayPause: () => boolean, signal: AbortSignal) => Promise<AcpPausedWork | undefined>

  get waitingToRetry(): boolean {
    return this.waitingCount > 0
  }

  /** Where the running prompt stands after a busy refusal; undefined before one. */
  get retry(): 'waiting' | 'sent' | undefined {
    return this.waitingCount > 0 ? 'waiting' : this.refused ? 'sent' : undefined
  }

  trackGoalStopRecovery(
    report: (recovery: AcpGoalStopRecovery) => void,
    saved: AcpGoalStopRecovery | undefined,
    confirmStopped: AcpPausedWork['confirmStopped']
  ): void {
    this.reportRecovery = report
    if (saved) {
      this.retainFailure(
        new AcpPromptRestorationError(
          'The agent did not confirm the state of its goal.',
          undefined,
          saved
        ),
        confirmStopped
      )
    }
  }

  private retainFailure(
    error: AcpPromptRestorationError,
    confirmStopped: AcpPausedWork['confirmStopped']
  ): void {
    this.restorationFailure = { error, confirmStopped }
    this.reportRecovery?.(error.recovery)
  }

  /** Lets paused work go on for `active`'s message; a person's Stop leaves it paused. */
  private async resume(paused: AcpPausedWork, active: AbortController): Promise<void> {
    if (this.paused === paused) {
      this.paused = null
      this.pausedOwner = undefined
    }
    const mayResume = () => !this.restorationClosed && !this.closedWith && !this.stopped.has(active)
    if (!mayResume()) {
      return
    }
    this.restoring = active
    const sent = paused.resume(mayResume)
    const settled = sent.then(
      () => undefined,
      () => undefined
    )
    this.resuming = settled
    try {
      await sent
    } catch (error) {
      // An unaddressed resume cannot be retried: the current goal or its host may have changed.
      const failure = new AcpPromptRestorationError(
        'The agent did not confirm that it resumed the work paused for a message. It may still be paused.',
        { cause: error },
        recoveryForWork(paused)
      )
      this.retainFailure(failure, paused.confirmStopped)
      if (this.closedWith || active.signal.aborted) {
        console.warn('[acp] the agent did not resume the work paused for a message', error)
      } else {
        throw failure
      }
    } finally {
      if (this.resuming === settled) {
        this.resuming = undefined
        this.restoring = undefined
      }
    }
  }

  private async pauseForPrompt(active: AbortController): Promise<AcpPausedWork | null> {
    const mayPause = () => !this.closedWith && !active.signal.aborted && !this.stopped.has(active)
    try {
      return (await this.makeRoom?.(mayPause, active.signal)) ?? null
    } catch (error) {
      if (error instanceof AcpPromptPauseUnconfirmedError) {
        this.retainFailure(error, error.work.confirmStopped)
        if (!this.closedWith && !this.stopped.has(active)) {
          throw error
        }
      }
      if (this.closedWith || active.signal.aborted) {
        console.warn('[acp] the agent did not confirm the pause for a withdrawn message', error)
        return null
      }
      throw new AcpPromptPreparationError(
        'The agent did not confirm that it paused its work for this message',
        { cause: error }
      )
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
        if (this.resuming) {
          await waitForPromiseWithSignal(this.resuming, active.signal).catch(() => undefined)
        }
        if (!this.closedWith && !active.signal.aborted) {
          if (this.restorationFailure) {
            throw this.restorationFailure.error
          }
          this.paused = await this.pauseForPrompt(active)
          this.pausedOwner = this.paused ? active : undefined
          this.refused = this.paused !== null
        }
      }
      for (;;) {
        const { paused } = this
        if (paused) {
          const waits = !this.closedWith && !active.signal.aborted
          // Resumed any earlier, the end of the turn it was in would start the next one.
          if (waits && !(await this.pausedWorkIdle(paused, active))) {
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
          this.paused = await this.pauseForPrompt(active)
          this.pausedOwner = this.paused ? active : undefined
        }
        await delayUnlessAborted(this.paused ? PAUSED_TURN_POLL_MS : delayMs, active.signal)
        delayMs = Math.min(delayMs * 2, 5_000)
      }
    } finally {
      release()
      if (this.paused) {
        // An error settling a prompt still releases a pause already owned by it.
        void this.resume(this.paused, active).catch((error: unknown) => {
          console.warn('[acp] the agent did not resume the work paused for a message', error)
        })
      }
    }
  }

  private async pausedWorkIdle(work: AcpPausedWork, active: AbortController): Promise<boolean> {
    try {
      return await waitForPromiseWithSignal(work.idle(), active.signal)
    } catch (cause) {
      if (active.signal.aborted) {
        return true
      }
      this.paused = null
      this.pausedOwner = undefined
      const error = new AcpPromptRestorationError(
        'The agent did not confirm that its paused turn ended. It may still be paused.',
        { cause },
        recoveryForWork(work)
      )
      this.retainFailure(error, work.confirmStopped)
      throw error
    }
  }

  /** A person's Stop: waiting messages go, and work paused for one stays paused. Resolves once a
   *  resume already sent is answered. */
  stop(): Promise<void> {
    if (this.restoring) {
      this.stopped.add(this.restoring)
    }
    for (const active of this.active) {
      this.stopped.add(active)
      active.abort()
    }
    return this.resuming ?? Promise.resolve()
  }

  /** Only a person confirming the same stopped work may discharge its restoration obligation. */
  async confirmOwnWorkStopped(
    id: string,
    request: AcpExtensionRequest,
    isCurrent: () => boolean,
    holdSends: () => Promise<void>
  ): Promise<boolean> {
    const failure = this.restorationFailure
    const canConfirm = () =>
      this.restorationFailure === failure &&
      !this.closedWith &&
      this.active.size === 0 &&
      isCurrent()
    if (
      failure?.error.recoveryId !== id ||
      !canConfirm() ||
      !(await failure.confirmStopped(request)) ||
      !canConfirm()
    ) {
      return false
    }
    // Stop acceptance holds queued sends before the next prompt can pass this gate.
    await holdSends()
    if (!canConfirm()) {
      return false
    }
    this.restorationFailure = undefined
    return true
  }

  /** A close deadline has elapsed: never write a resume after session/close starts. */
  sealRestoration(): void {
    if (this.paused && this.pausedOwner && !this.stopped.has(this.pausedOwner)) {
      const work = this.paused
      this.paused = null
      this.pausedOwner = undefined
      this.retainFailure(
        new AcpPromptRestorationError(
          'The agent may still have work paused for a message that closed before it could resume.',
          undefined,
          recoveryForWork(work)
        ),
        work.confirmStopped
      )
    }
    this.restorationClosed = true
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
