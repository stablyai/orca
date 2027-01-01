import { providerRelayRunLiveness } from '../../../provider-relay/provider-relay-run-liveness'
import { StructuredAgentSessionEvictionError } from './structured-agent-session-eviction'
import {
  stopStructuredAgentSessionAgentUnderSerialize,
  type StructuredAgentSessionCloseCause,
  type StructuredAgentSessionLifetimeContext
} from './structured-agent-session-host-lifetime'
import { recordStopEvent } from './structured-agent-session-host-stop-event'
import {
  keptAgentMayStillRun,
  keptAgentStillRuns,
  keptRelayedRun,
  settleEndedKeptAgentTurn,
  stopKeptAgentTurn
} from './structured-agent-session-kept-agent-stop'
import { forgetOwedAgentStop, oweKeptAgentStop } from './structured-agent-session-owed-agent-stop'
import type { StructuredAgentSessionEvictedBy } from './structured-agent-session-stop-cause'

/** Stops a closed chat's provider. One a person's close ended while it ran did not exit on its own,
 *  so the host hears of it. Call under the session's serialization. 'reopened' means the chat was
 *  opened again before its agent was proven stopped. */
export async function stopClosedChat(
  context: StructuredAgentSessionLifetimeContext,
  serialize: (sessionId: string, task: () => Promise<void>) => Promise<void>,
  sessionId: string,
  {
    cause,
    evictedBy,
    closedWhenAsked
  }: {
    cause: StructuredAgentSessionCloseCause
    evictedBy?: StructuredAgentSessionEvictedBy
    closedWhenAsked: boolean
  }
): Promise<'closed' | 'reopened'> {
  const session = context.sessions.get(sessionId)
  const running = session?.child
  await stopStructuredAgentSessionAgentUnderSerialize(context, sessionId, { cause, evictedBy })
  // An agent the terminal host still keeps for a chat not reattached yet has no child to stop.
  const record = context.deps.store.getRecord(sessionId)
  if (!running && record && keptAgentMayStillRun(record)) {
    const runId = keptRelayedRun(record)?.id
    const shouldStop =
      cause === 'user-close' &&
      runId !== undefined &&
      (closedWhenAsked || context.deps.store.isSessionExplicitlyClosed(sessionId))
        ? () =>
            keptRelayedRun(context.deps.store.getRecord(sessionId))?.id === runId &&
            context.deps.store.isSessionExplicitlyClosed(sessionId)
        : undefined
    let stillRuns = keptAgentStillRuns(sessionId)
    if (!stillRuns) {
      // Not the run gate: it answers unknown when the exit is proven but settling it fails.
      const verdict = await providerRelayRunLiveness(record, {
        fresh: true,
        requireTreeCloseProof: true
      }).catch(() => 'unknown' as const)
      if (verdict === 'gone') {
        await settleEndedKeptAgentTurn(context, sessionId)
        forgetOwedAgentStop(sessionId)
        return 'closed'
      }
      stillRuns = verdict === 'kept'
    }
    const fence = context.deps.store.getConversation(sessionId)?.currentFence
    const turn = stillRuns ? await session?.journal.reads.runningTurn({ root: true }) : null
    if (shouldStop && !shouldStop()) {
      return 'reopened'
    }
    const settle =
      session && turn
        ? await recordStopEvent(context, sessionId, session, { cause, evictedBy }, turn.turnId)
        : null
    try {
      if (!stillRuns) {
        throw new StructuredAgentSessionEvictionError(
          'stop-provider-child',
          sessionId,
          new Error('kept agent exit was not proven')
        )
      }
      if (!(await stopKeptAgentTurn(context, sessionId, shouldStop))) {
        // The cancelled close may still have reached the agent; the owed stop settles its turn.
        oweKeptAgentStop(context, serialize, sessionId, cause)
        return 'reopened'
      }
      forgetOwedAgentStop(sessionId)
    } catch (error) {
      const alreadyOwed = oweKeptAgentStop(context, serialize, sessionId, cause)
      if (shouldStop && !shouldStop()) {
        return 'reopened'
      }
      // Only a person's repeated close goes through; an evict's caller acts on the proof each time.
      if (!alreadyOwed || cause === 'evict') {
        throw error
      }
      return 'closed'
    } finally {
      session?.journal.stopMarks.settled(settle)
    }
    if (cause === 'user-close' && fence !== undefined) {
      context.deps.onUserClosedProvider?.({ sessionId, fence })
    }
  }
  const ended = session?.lastEndedChild
  // This close ended a live provider only when both causes are a person's: one that joined another stop did not.
  if (cause === 'user-close' && running && ended?.cause === 'user-close') {
    context.deps.onUserClosedProvider?.({ sessionId, fence: ended.fence })
  }
  return 'closed'
}
