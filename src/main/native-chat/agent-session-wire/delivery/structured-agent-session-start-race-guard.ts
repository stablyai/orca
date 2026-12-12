import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import type { StructuredAgentSessionHostSession } from '../host/structured-agent-session-host-types'
import type { StructuredAgentSessionLogger } from '../host/structured-agent-session-logger'
import { failedProviderChildStart } from '../host/structured-agent-session-provider-child'
import type { StructuredAgentSessionResumeOutcome } from '../startup/structured-agent-session-agent-start'
import type { StructuredAgentSessionStartFailureCause } from '../startup/structured-agent-session-failure-text'
import { oldestQueuedSubmission } from '../startup/structured-agent-session-start-failure-row'
import { structuredAgentSessionEndedChildFailure } from '../termination/structured-agent-session-ended-child-failure'

export async function failOldestQueuedSubmission(
  session: StructuredAgentSessionHostSession | undefined,
  fail: (
    cause: StructuredAgentSessionStartFailureCause,
    clientMessageId: string | null
  ) => Promise<unknown>,
  cause: StructuredAgentSessionStartFailureCause,
  expectedId?: string
): Promise<void> {
  const selected = session && (await oldestQueuedSubmission(session))
  if (expectedId !== undefined && selected?.clientMessageId !== expectedId) {
    return
  }
  await fail(cause, selected?.clientMessageId ?? null)
}

// Bound repeated empty/aborted startup cycles for the same queued message (e.g. SIGTERM 143 race).
const START_RACE_BACKOFF_MS = [250, 500, 1_000, 2_000] as const
const MAX_CONSECUTIVE_EMPTY_STARTS = 5

function sleepWithAbort(delayMs: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.resolve()
  }
  return new Promise((resolve) => {
    const onAbort = (): void => {
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, delayMs)
    timer.unref?.()
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

function isUserInitiatedStop(session: StructuredAgentSessionHostSession): boolean {
  const cause = session.lastEndedChild?.cause
  return cause === 'user-stop' || cause === 'user-close' || cause === 'context-clear'
}

export type StructuredAgentSessionStartRaceGuardDeps = {
  logger: StructuredAgentSessionLogger
  sessionId: string
  getSession: () => StructuredAgentSessionHostSession | undefined
  signal: AbortSignal
  isDisposed: () => boolean
  owned: <T>(task: () => Promise<T>) => Promise<T | 'stop'>
  stop: () => 'stop'
  fail: (
    cause: StructuredAgentSessionStartFailureCause,
    clientMessageId: string | null
  ) => Promise<unknown>
}

export class StructuredAgentSessionStartRaceGuard {
  private consecutiveEmptyStarts = 0
  private lastClientMessageId: string | null = null

  constructor(private readonly deps: StructuredAgentSessionStartRaceGuardDeps) {}

  reset(): void {
    this.consecutiveEmptyStarts = 0
    this.lastClientMessageId = null
  }

  /** Wait for an agent start and apply exponential backoff + circuit-breaking on empty start loops. */
  async awaitStartOrTrip(prepared: {
    clientMessageId: string
    start: { outcome: Promise<StructuredAgentSessionResumeOutcome> }
  }): Promise<boolean> {
    const { clientMessageId } = prepared
    if (this.lastClientMessageId !== clientMessageId) {
      this.consecutiveEmptyStarts = 0
      this.lastClientMessageId = clientMessageId
    }
    const previousEnded = this.deps.getSession()?.lastEndedChild
    let outcome: StructuredAgentSessionResumeOutcome
    try {
      outcome = await prepared.start.outcome
    } catch (error: unknown) {
      this.deps.logger.warn('waiting for an agent start failed', {
        scope: 'delivery-loop-start',
        sessionId: this.deps.sessionId,
        error
      })
      await this.deps.owned(async () => this.deps.stop()).catch(() => {})
      return false
    }
    if (this.deps.isDisposed() || this.deps.signal.aborted) {
      return false
    }
    const session = this.deps.getSession()
    if (!session || (session.child && !session.child.close)) {
      this.reset()
      return true
    }
    const stoppedThisStart =
      isUserInitiatedStop(session) &&
      (session.lastEndedChild !== previousEnded ||
        session.lastEndedChild?.startedFor === clientMessageId)
    // Non-aborted start failures already queued flight-failure settlement; user stops park immediately.
    if ((!outcome.ok && !outcome.aborted) || stoppedThisStart) {
      this.reset()
      return true
    }
    const ended = failedProviderChildStart(session)
    if (
      ended &&
      ended.startedFor === clientMessageId &&
      structuredAgentSessionEndedChildFailure(ended) !== null
    ) {
      this.reset()
      return true
    }
    // If this submission was already settled or deleted, let prepare() park without sleeping.
    const oldest = await oldestQueuedSubmission(session).catch(() => undefined)
    if (!oldest || oldest.clientMessageId !== clientMessageId) {
      this.reset()
      return true
    }
    this.consecutiveEmptyStarts += 1
    // Allow a single immediate fresh start when a kept agent had ended before acquisition.
    if (this.consecutiveEmptyStarts === 1 && session.lastEndedChild?.endedBeforeAcquire) {
      return true
    }
    if (this.consecutiveEmptyStarts >= MAX_CONSECUTIVE_EMPTY_STARTS) {
      this.deps.logger.warn('stopping repeated empty agent starts', {
        scope: 'delivery-loop-start-race',
        sessionId: this.deps.sessionId,
        clientMessageId,
        attempts: this.consecutiveEmptyStarts
      })
      await this.deps
        .owned(() =>
          failOldestQueuedSubmission(
            this.deps.getSession(),
            this.deps.fail,
            { failure: agentSessionFailureFact('startFailed') },
            clientMessageId
          )
        )
        .catch((error: unknown) => {
          this.deps.logger.warn('recording a start-race circuit trip failed', {
            scope: 'delivery-loop-start-race',
            sessionId: this.deps.sessionId,
            error
          })
        })
      return false
    }
    const delayMs =
      START_RACE_BACKOFF_MS[
        Math.min(this.consecutiveEmptyStarts - 1, START_RACE_BACKOFF_MS.length - 1)
      ]
    await sleepWithAbort(delayMs, this.deps.signal)
    return !this.deps.isDisposed() && !this.deps.signal.aborted
  }
}
