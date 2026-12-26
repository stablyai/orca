import type { AgentSessionConversationView } from '../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'

/** This host's chat records, read from the chat store directly so usage does not import runtime. */
export function readChatRecords(): {
  getRecord: (sessionId: string) => AgentSessionConversationView | null
} | null {
  const store = getStructuredAgentSessionHost()?.deps.store
  return store ? { getRecord: (sessionId) => store.getConversation(sessionId) } : null
}
