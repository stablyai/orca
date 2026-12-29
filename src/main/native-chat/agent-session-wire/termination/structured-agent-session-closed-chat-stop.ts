import {
  stopStructuredAgentSessionAgentUnderSerialize,
  type StructuredAgentSessionCloseCause,
  type StructuredAgentSessionLifetimeContext
} from './structured-agent-session-host-lifetime'
import { recordStopEvent } from './structured-agent-session-host-stop-event'
import { keptAgentStillRuns, stopKeptAgentTurn } from './structured-agent-session-kept-agent-stop'
import { forgetOwedAgentStop, oweKeptAgentStop } from './structured-agent-session-owed-agent-stop'
import type { StructuredAgentSessionEvictedBy } from './structured-agent-session-stop-cause'

/** Stops a closed chat's provider. One a person's close ended while it ran did not exit on its own,
 *  so the host hears of it. Call under the session's serialization. */
export async function stopClosedChat(
  context: StructuredAgentSessionLifetimeContext,
  serialize: (sessionId: string, task: () => Promise<void>) => Promise<void>,
  sessionId: string,
  cause: StructuredAgentSessionCloseCause,
  evictedBy?: StructuredAgentSessionEvictedBy
): Promise<void> {
  const session = context.sessions.get(sessionId)
  const running = session?.child
  await stopStructuredAgentSessionAgentUnderSerialize(context, sessionId, { cause, evictedBy })
  // An agent the terminal host still keeps for a chat not reattached yet has no child to stop.
  if (!running && keptAgentStillRuns(sessionId)) {
    const fence = context.deps.store.getConversation(sessionId)?.currentFence
    const turn = await session?.journal.reads.runningTurn({ root: true })
    const settle =
      session && turn
        ? await recordStopEvent(context, sessionId, session, { cause, evictedBy }, turn.turnId)
        : null
    try {
      await stopKeptAgentTurn(context, sessionId)
      forgetOwedAgentStop(sessionId)
    } catch (error) {
      // The first close reports it; a later one goes through, and the stop follows on its own.
      if (!oweKeptAgentStop(context, serialize, sessionId, cause)) {
        throw error
      }
      return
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
}
