import {
  isStructuredAgentSessionHostTabId,
  structuredAgentSessionHostTabId
} from '#shared/agent-session/view/structured-agent-session-host-tab-id'
import {
  newDraftConversations,
  reopenedTabs as reopenedDraftConversations,
  type DraftConversations
} from './mobile-native-chat-draft-conversations'

// Either row can load first, and a chat with only annotations has no saved text row.
const workspaces = new Map<string, DraftConversations>()

export function draftConversationsFor(hostId: string, worktreeId: string): DraftConversations {
  const key = JSON.stringify([hostId, worktreeId])
  let conversations = workspaces.get(key)
  if (!conversations) {
    conversations = newDraftConversations()
    workspaces.set(key, conversations)
  }
  return conversations
}

/** Unlisted tabs whose chat is listed under another id, with that id. */
export function reopenedTabs(
  conversations: DraftConversations,
  saved?: ReadonlyMap<string, { sessionId?: string }>
): Map<string, string> {
  for (const [tabId, { sessionId }] of saved ?? []) {
    // Drafts saved before sessions were kept still name theirs in the host's first tab id.
    const session =
      sessionId ??
      (isStructuredAgentSessionHostTabId(tabId)
        ? tabId.slice(structuredAgentSessionHostTabId('').length)
        : undefined)
    if (session && !conversations.sessions.has(tabId)) {
      conversations.sessions.set(tabId, session)
    }
  }
  return reopenedDraftConversations(conversations)
}
