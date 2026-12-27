import {
  AI_VAULT_TITLE_FIT,
  aiVaultTitleFit,
  aiVaultTitleMatchesTerms,
  aiVaultTitleQuery,
  closerAiVaultTitleFit,
  type AiVaultSearchNamedSession,
  type AiVaultTitleQuery
} from '../../../shared/ai-vault/search/ai-vault-search-title-match'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  historyConversation,
  listStructuredProviderSessionOwnership
} from '../../native-chat/agent-session-wire/host/structured-provider-session-ownership'
import type { AgentSessionConversationView } from '#shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { historyRowOwnershipLookup } from './history-row-ownership-lookup'
import { structuredAgentRuntimeMetadata } from '../../runtime/agent-session/installation/structured-agent-runtime-metadata'

/** History rows of the chats whose name matches the query; the index holds transcript titles only. */
export function historyRowsOfChatsNamed(query: string): AiVaultSearchNamedSession[] {
  const store = getStructuredAgentSessionHost()?.deps.store
  const titleQuery = aiVaultTitleQuery(query)
  if (!store || titleQuery.terms.length === 0) {
    return []
  }
  return historyRowsOfChats(
    store
      .listConversations()
      .filter((chat) => aiVaultTitleMatchesTerms(chat.conversationName ?? '', titleQuery.terms)),
    titleQuery
  )
}

/** Every history row a chat can be listed by: its provider transcripts and its own journal.
 *  With `titleQuery`, each row carries how closely its chat's name fits it. `everyPast` adds each
 *  past conversation the chat still owns, not only the one it just left. */
export function historyRowsOfChats(
  chats: readonly AgentSessionConversationView[],
  titleQuery?: AiVaultTitleQuery,
  { everyPast = false }: { everyPast?: boolean } = {}
): AiVaultSearchNamedSession[] {
  // A chat without a provider transcript is indexed from its journal, under its own id.
  const rows: {
    provider: string
    sessionId: string
    conversationName?: string
    /** Offered only if its row opens this chat. */
    opens?: string
  }[] = [
    ...listStructuredProviderSessionOwnership(chats).map((ownership) => ({
      provider: ownership.provider,
      sessionId: ownership.providerSessionId,
      conversationName: ownership.conversationName
    })),
    // A chat that has just left its conversation is found by its latest past one.
    ...chats.flatMap(({ sessionId: opens, conversationName, providerHandleChain, ...chat }) => {
      const pasts = everyPast
        ? (chat.pastConversations ?? [])
        : providerHandleChain.length === 0
          ? (chat.pastConversations?.slice(-1) ?? [])
          : []
      return pasts.map((past) => {
        const { provider, providerSessionId } = historyConversation(past.provider, past)
        return { provider, sessionId: providerSessionId, conversationName, opens }
      })
    }),
    ...chats
  ]
  const ownerOf = historyRowOwnershipLookup()
  // A chat resumed many times repeats one provider id; each row is named once, by its closest name.
  const sessions = new Map<string, AiVaultSearchNamedSession>()
  for (const { provider, sessionId, conversationName, opens } of rows) {
    for (const agent of structuredAgentRuntimeMetadata(provider)?.sessionHistory.rowAgents ?? []) {
      if (sessionId && (!opens || ownerOf?.({ agent, sessionId })?.sessionId === opens)) {
        const key = `${agent}\0${sessionId}`
        if (!titleQuery) {
          sessions.set(key, { agent, sessionId })
          continue
        }
        const fit = aiVaultTitleFit(conversationName ?? '', titleQuery)
        const known = sessions.get(key)?.fit ?? AI_VAULT_TITLE_FIT.none
        sessions.set(key, { agent, sessionId, fit: closerAiVaultTitleFit(fit, known) })
      }
    }
  }
  return [...sessions.values()]
}
