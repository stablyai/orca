import {
  aiVaultTitleMatchesTerms,
  aiVaultTitleSearchTerms,
  type AiVaultSearchNamedSession
} from '../../../shared/ai-vault/search/ai-vault-search-title-match'
import {
  aiVaultWorkspaceOwnerMatchesId,
  type AiVaultWorkspaceScopeOwner
} from '../../../shared/ai-vault/session-display/ai-vault-workspace-scope-filter'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { listStructuredProviderSessionOwnership } from '../../native-chat/agent-session-wire/host/structured-provider-session-ownership'
import { structuredAgentRuntimeMetadata } from '../../runtime/agent-session/installation/structured-agent-runtime-metadata'

/** History rows of the chats whose name matches the query; the index holds transcript titles only. */
export function historyRowsOfChatsNamed(
  query: string,
  workspaceOwner?: AiVaultWorkspaceScopeOwner | null
): AiVaultSearchNamedSession[] {
  const store = getStructuredAgentSessionHost()?.deps.store
  const terms = aiVaultTitleSearchTerms(query)
  if (!store || terms.length === 0) {
    return []
  }
  const named = store
    .listConversations()
    .filter(
      (chat) =>
        (!workspaceOwner ||
          aiVaultWorkspaceOwnerMatchesId(workspaceOwner, chat.location.workspaceId)) &&
        aiVaultTitleMatchesTerms(chat.conversationName ?? '', terms)
    )
  // A chat without a provider transcript is indexed from its journal, under its own id.
  const rows = [
    ...listStructuredProviderSessionOwnership(named).map((ownership) => ({
      provider: ownership.provider,
      sessionId: ownership.providerSessionId
    })),
    ...named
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
