import type { AgentSessionCloseObserver } from '../providers/structured-agent-session-adapter-stop'
import type { StructuredAgentSessionObservedWork } from '../observations/structured-agent-session-observed-work'
import { heldStructuredAgentSessionCurrentWork } from '../observations/structured-agent-session-host-current-work'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import type {
  StructuredAgentSessionEvictedBy,
  StructuredAgentSessionStopCause
} from './structured-agent-session-stop-cause'
import type { StructuredAgentSessionLifetimeContext } from './structured-agent-session-host-lifetime'
import type { StructuredAgentSessionHostSession } from '../host/structured-agent-session-host-types'
import type { StructuredAgentSessionHostRuntimeState } from '../host/structured-agent-session-host-runtime-state'
import { structuredAgentSessionConversationFence } from '../host/structured-agent-session-provider-child'
import type { JournalStopSettle } from '../../agent-session-journal/queued-messages/queued-message-pause-marks'
import { sentSinceStop } from '../delivery/structured-agent-session-queued-stop'
import type { AgentSessionResumeTrigger } from '../../../../shared/agent-session/lifecycle/resume/agent-session-resume-marker'
import type { SubmissionRejectionFact } from '../../../../shared/agent-session/failures/agent-session-failure'

/** Personal Stop already records its event; other host stops record cause, while quit uses cut-turn rows. */
export type StructuredAgentSessionStopEnding =
  | { recorded: 'user-stop'; observeClose?: AgentSessionCloseObserver }
  | {
      cause: Exclude<StructuredAgentSessionStopCause, 'user-stop'>
      evictedBy?: StructuredAgentSessionEvictedBy
      onEvicted?: () => void
      reason?: string
      failure?: SubmissionRejectionFact
      quit?: AgentSessionResumeTrigger
      /** Idle retirement of unanswered sends records no active-work Stop. */
      resting?: true
      /** The person asked for what stops it, so the cut turn ends as their own Stop would. */
      asked?: true
      /** Decided at the instant the child would be marked closing: false, or provider work still
       *  entering the journal, leaves it running. */
      onlyIf?: () => boolean
    }

const STOP_EVENT_DRAIN_TIMEOUT_MS = 1_000

/** Bounded so a stalled provider write cannot hold the session lane. */
export function drainStructuredAgentSessionProviderEvidence(
  runtimeState: Pick<StructuredAgentSessionHostRuntimeState, 'flushEventSink'>,
  sessionId: string
): Promise<'drained' | 'failed' | 'slow'> {
  return withTimeout(
    runtimeState.flushEventSink(sessionId).then(
      () => 'drained' as const,
      () => 'failed' as const
    ),
    STOP_EVENT_DRAIN_TIMEOUT_MS,
    'slow' as const
  )
}

/** Drain provider evidence before deciding whether work ended; skip recorded/personal, quit, resting and joined closes. */
export async function stopEndsWork(
  context: StructuredAgentSessionLifetimeContext,
  sessionId: string,
  session: StructuredAgentSessionHostSession,
  ending: StructuredAgentSessionStopEnding
): Promise<{ turnId: string | null } | null> {
  const { child, journal } = session
  if (
    'recorded' in ending ||
    ending.quit ||
    ending.resting ||
    ending.cause === 'context-clear' ||
    !child
  ) {
    return null
  }
  // Failed drains leave current state authoritative; timed-out drains may still owe an accepted turn row.
  const drain = await drainStructuredAgentSessionProviderEvidence(context.runtimeState, sessionId)
  try {
    const work = await heldStructuredAgentSessionCurrentWork(
      context.deps.store,
      sessionId,
      journal,
      session
    )
    const working =
      (drain === 'slow' && (await journal.stopMarks.latestAcceptedSendUnopened())) || work.working()
    return working && (ending.cause === 'user-close' || !(await defersToPersonsStop(session, work)))
      ? { turnId: work.activeTurnId() }
      : null
  } catch (error) {
    if (ending.cause !== 'host-stop' || child.phase !== 'starting') {
      throw error
    }
    // A failed start must still close its child when the journal cannot tell us which turn to mark.
    context.deps.logger.warn('could not read work while closing a failed start', {
      scope: 'stop-event',
      sessionId,
      error
    })
    return null
  }
}

/** Host Stops must not overwrite personal cancellation or lift its still-active queue pause. */
async function defersToPersonsStop(
  session: StructuredAgentSessionHostSession,
  work: StructuredAgentSessionObservedWork
): Promise<boolean> {
  const { journal } = session
  const live = work.activeTurnId()
  if (live !== null) {
    return journal.stopMarks.personStopDecides(live)
  }
  const inForce = await journal.queuedMessages.userStopInForce()
  return (
    (inForce !== null && !(await sentSinceStop(journal, inForce))) ||
    (await journal.stopMarks.personStopDecides(null))
  )
}

/** Issue before kill without awaiting persistence; unnamed user-close binds until the caller settles it. */
export function recordStopEvent(
  context: StructuredAgentSessionLifetimeContext,
  sessionId: string,
  session: StructuredAgentSessionHostSession,
  ending: StructuredAgentSessionStopEnding,
  turnId: string | null
): Promise<JournalStopSettle | null> {
  if ('recorded' in ending) {
    return Promise.resolve(null)
  }
  const fence = structuredAgentSessionConversationFence(context.deps.store, sessionId)
  return session.journal
    .appendStopEvent(
      {
        reason: ending.cause,
        ...(turnId !== null ? { turnId } : {}),
        ...(ending.asked ? { asked: true } : {})
      },
      fence
    )
    .then(
      () => (ending.cause === 'user-close' ? session.journal.stopMarks.beginSettle() : null),
      (error: unknown) => {
        context.deps.logger.warn("a host stop's Stop event row skipped", {
          scope: 'stop-event',
          sessionId,
          error
        })
        return null
      }
    )
}
