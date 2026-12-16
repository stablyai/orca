import {
  aiVaultTitleMatchesTerms,
  aiVaultTitleSearchTerms,
  type AiVaultSearchNamedSession
} from '../../../shared/ai-vault/search/ai-vault-search-title-match'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { listStructuredProviderSessionOwnership } from '../../native-chat/agent-session-wire/host/structured-provider-session-ownership'
import type { AgentSessionConversationView } from '../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { structuredAgentRuntimeMetadata } from '../../runtime/agent-session/installation/structured-agent-runtime-metadata'

/** History rows of the chats whose name matches the query; the index holds transcript titles only. */
export function historyRowsOfChatsNamed(query: string): AiVaultSearchNamedSession[] {
  const store = getStructuredAgentSessionHost()?.deps.store
  const terms = aiVaultTitleSearchTerms(query)
  if (!store || terms.length === 0) {
    return []
  }
  return historyRowsOfChats(
    store
      .listConversations()
      .filter((chat) => aiVaultTitleMatchesTerms(chat.conversationName ?? '', terms))
  )
}

/** Every history row a chat can be listed by: its provider transcripts and its own journal. */
export function historyRowsOfChats(
  chats: readonly AgentSessionConversationView[]
): AiVaultSearchNamedSession[] {
  // A chat without a provider transcript is indexed from its journal, under its own id.
  const rows = [
    ...listStructuredProviderSessionOwnership(chats).map((ownership) => ({
      provider: ownership.provider,
      sessionId: ownership.providerSessionId
    })),
    ...chats
  ]
  // A chat resumed many times repeats one provider id; each row is named once.
  const sessions = new Map<string, AiVaultSearchNamedSession>()
  for (const { provider, sessionId } of rows) {
    for (const agent of structuredAgentRuntimeMetadata(provider)?.sessionHistory.rowAgents ?? []) {
      if (sessionId) {
        sessions.set(`${agent}\0${sessionId}`, { agent, sessionId })
      }
    }
  }
  return [...sessions.values()]
}
