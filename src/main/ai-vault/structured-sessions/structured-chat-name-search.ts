import {
  AI_VAULT_TITLE_FIT,
  aiVaultTitleFit,
  aiVaultTitleMatchesTerms,
  aiVaultTitleQuery,
  closerAiVaultTitleFit,
  type AiVaultSearchNamedSession
} from '../../../shared/ai-vault/search/ai-vault-search-title-match'
import {
  aiVaultWorkspaceOwnerMatchesId,
  type AiVaultWorkspaceScopeOwner
} from '../../../shared/ai-vault/session-display/ai-vault-workspace-scope-filter'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  historyConversation,
  listStructuredProviderSessionOwnership
} from '../../native-chat/agent-session-wire/host/structured-provider-session-ownership'
import { historyRowOwnershipLookup } from './history-row-ownership-lookup'
import { structuredAgentRuntimeMetadata } from '../../runtime/agent-session/installation/structured-agent-runtime-metadata'
import { resolvePlacedOwnerWorkspaceId } from './workspace-scope-ownership'

/** History rows of the chats whose name matches the query; the index holds transcript titles only. */
export function historyRowsOfChatsNamed(
  query: string,
  workspaceOwner?: AiVaultWorkspaceScopeOwner | null
): AiVaultSearchNamedSession[] {
  const store = getStructuredAgentSessionHost()?.deps.store
  const titleQuery = aiVaultTitleQuery(query)
  if (!store || titleQuery.terms.length === 0) {
    return []
  }
  const named = store
    .listConversations()
    .filter(
      (chat) =>
        (!workspaceOwner ||
          aiVaultWorkspaceOwnerMatchesId(
            workspaceOwner,
            resolvePlacedOwnerWorkspaceId(chat.sessionId) ?? chat.location.workspaceId
          )) &&
        aiVaultTitleMatchesTerms(chat.conversationName ?? '', titleQuery.terms)
    )
  // A chat without a provider transcript is indexed from its journal, under its own id.
  const rows: {
    provider: string
    sessionId: string
    conversationName?: string
    /** Offered only if its row opens this chat. */
    opens?: string
  }[] = [
    ...listStructuredProviderSessionOwnership(named).map((ownership) => ({
      provider: ownership.provider,
      sessionId: ownership.providerSessionId,
      conversationName: ownership.conversationName
    })),
    // A chat that has just left its conversation is found by its latest past one.
    ...named.flatMap(({ sessionId: opens, conversationName, providerHandleChain, ...chat }) => {
      const past = providerHandleChain.length === 0 ? chat.pastConversations?.at(-1) : undefined
      if (!past) {
        return []
      }
      const { provider, providerSessionId } = historyConversation(past.provider, past)
      return [{ provider, sessionId: providerSessionId, conversationName, opens }]
    }),
    ...named
  ]
  const ownerOf = historyRowOwnershipLookup()
  // A chat resumed many times repeats one provider id; each row is named once, by its closest name.
  const sessions = new Map<string, AiVaultSearchNamedSession>()
  for (const { provider, sessionId, conversationName, opens } of rows) {
    const fit = aiVaultTitleFit(conversationName ?? '', titleQuery)
    for (const agent of structuredAgentRuntimeMetadata(provider)?.sessionHistory.rowAgents ?? []) {
      if (sessionId && (!opens || ownerOf?.({ agent, sessionId })?.sessionId === opens)) {
        const key = `${agent}\0${sessionId}`
        const known = sessions.get(key)?.fit ?? AI_VAULT_TITLE_FIT.none
        sessions.set(key, { agent, sessionId, fit: closerAiVaultTitleFit(fit, known) })
      }
    }
  }
  return [...sessions.values()]
}
