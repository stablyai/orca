import {
  aiVaultTitleFit,
  aiVaultTitleMatchesTerms,
  aiVaultTitleQuery,
  type AiVaultSearchNamedSession
} from '../../../shared/ai-vault/search/ai-vault-search-title-match'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { listStructuredProviderSessionOwnership } from '../../native-chat/agent-session-wire/host/structured-provider-session-ownership'
import { historyRowOwnershipLookup } from './history-row-ownership-lookup'
import { structuredAgentRuntimeMetadata } from '../../runtime/agent-session/installation/structured-agent-runtime-metadata'

/** History rows of the chats whose name matches the query; the index holds transcript titles only. */
export function historyRowsOfChatsNamed(query: string): AiVaultSearchNamedSession[] {
  const store = getStructuredAgentSessionHost()?.deps.store
  const titleQuery = aiVaultTitleQuery(query)
  if (!store || titleQuery.terms.length === 0) {
    return []
  }
  const named = store
    .listConversations()
    .filter((chat) => aiVaultTitleMatchesTerms(chat.conversationName ?? '', titleQuery.terms))
  const ownerOf = historyRowOwnershipLookup()
  const perChat = named.map((chat) => {
    const held = listStructuredProviderSessionOwnership([chat], { includePast: true })
    // What the chat continues first; one without a provider transcript is indexed under its own id.
    const ids = [
      ...held.filter(({ role }) => role === 'head'),
      { provider: chat.provider, providerSessionId: chat.sessionId },
      ...held.filter(({ role }) => role !== 'head')
    ]
    const fit = aiVaultTitleFit(chat.conversationName ?? '', titleQuery)
    const rows = new Map<string, AiVaultSearchNamedSession>()
    for (const { provider, providerSessionId: sessionId } of ids) {
      const agents = structuredAgentRuntimeMetadata(provider)?.sessionHistory.rowAgents ?? []
      for (const agent of agents) {
        // A conversation two chats held lists under one of them; only that one's name finds it.
        if (sessionId && ownerOf?.({ agent, sessionId })?.sessionId === chat.sessionId) {
          rows.set(`${agent}\0${sessionId}`, { agent, sessionId, fit })
        }
      }
    }
    return [...rows.values()]
  })
  // The search caps this list, so every chat's first row comes before any chat's second.
  return perChat
    .flatMap((rows) => rows.map((row, depth) => ({ row, depth })))
    .sort((a, b) => a.depth - b.depth)
    .map(({ row }) => row)
}
