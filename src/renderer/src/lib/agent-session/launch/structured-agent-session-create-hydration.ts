import { hasStructuredAgentLaunchCancellationTombstonePersisted } from './structured-agent-session-launch-persistence'
import { wasStructuredAgentLaunchClosedByLocalCancel } from './structured-agent-session-local-launch-cancel'
import { getStructuredAgentSessionReadOwner } from '@/runtime/native-chat/session-read/structured-agent-session-read-owner'
import { noteStructuredAgentSessionFence } from '@/lib/agent-session/messaging/structured-agent-session-send-attempt'
import type { AgentSessionHistoryPage } from '#shared/agent-session/agent-session-wire'
import type { StructuredAgentSessionLaunchIntent } from './structured-agent-session-launch-intent'

/** The host's create proof belongs to the existing reader until its tab closes. Without a whole
 *  first page the reader reads its own. */
export function publishStructuredAgentSessionCreateHydration(
  intent: StructuredAgentSessionLaunchIntent,
  page: AgentSessionHistoryPage | null,
  fence: number
): void {
  if (
    hasStructuredAgentLaunchCancellationTombstonePersisted(intent.sessionId) ||
    // A local cancel closes the chat without a tombstone.
    wasStructuredAgentLaunchClosedByLocalCancel(intent.sessionId)
  ) {
    return
  }
  if (page) {
    getStructuredAgentSessionReadOwner(intent.sessionId, intent.target).publishCreated(page)
  }
  noteStructuredAgentSessionFence(intent.sessionId, fence)
}
