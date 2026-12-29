import {
  stopStructuredAgentSessionAgentUnderSerialize,
  type StructuredAgentSessionCloseCause,
  type StructuredAgentSessionLifetimeContext
} from './structured-agent-session-host-lifetime'
import { StructuredAgentSessionEvictionError } from './structured-agent-session-eviction'
import { keptAgentStillRuns, endKeptAgent } from './structured-agent-session-kept-agent-stop'
import type { StructuredAgentSessionEvictedBy } from './structured-agent-session-stop-cause'

/** Stops a closed chat's provider. One a person's close ended while it ran did not exit on its own,
 *  so the host hears of it. Call under the session's serialization. */
export async function stopClosedChat(
  context: StructuredAgentSessionLifetimeContext,
  sessionId: string,
  cause: StructuredAgentSessionCloseCause,
  evictedBy?: StructuredAgentSessionEvictedBy
): Promise<void> {
  const session = context.sessions.get(sessionId)
  const running = session?.child
  await stopStructuredAgentSessionAgentUnderSerialize(context, sessionId, { cause, evictedBy })
  // An agent the terminal host still keeps for a chat not reattached yet has no child to stop.
  const kept = !running && keptAgentStillRuns(sessionId) && context.deps.store.getRecord(sessionId)
  if (kept && !(await endKeptAgent(kept))) {
    throw new StructuredAgentSessionEvictionError(
      'stop-provider-child',
      sessionId,
      new Error('kept agent exit was not proven')
    )
  }
  const ended = session?.lastEndedChild
  // This close ended a live provider only when both causes are a person's: one that joined another stop did not.
  if (cause === 'user-close' && running && ended?.cause === 'user-close') {
    context.deps.onUserClosedProvider?.({ sessionId, fence: ended.fence })
  }
}
