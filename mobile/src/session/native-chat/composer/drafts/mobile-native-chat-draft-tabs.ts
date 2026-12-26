import {
  isStructuredAgentSessionHostTabId,
  structuredAgentSessionHostTabId
} from '../../../../../../src/shared/agent-session/view/structured-agent-session-host-tab-id'

export type ListedChat = { id: string; sessionId: string }
export type DraftTabs = {
  listedChats: readonly ListedChat[]
  sessions: Map<string, string>
}

// Either row can load first, and a chat with only annotations has no saved text row.
const workspaces = new Map<string, DraftTabs>()

export function draftTabsFor(hostId: string, worktreeId: string): DraftTabs {
  const key = JSON.stringify([hostId, worktreeId])
  let tabs = workspaces.get(key)
  if (!tabs) {
    tabs = { listedChats: [], sessions: new Map() }
    workspaces.set(key, tabs)
  }
  return tabs
}

/** Unlisted tabs whose chat is listed under another id, with that id. */
export function reopenedTabs(
  { listedChats, sessions }: DraftTabs,
  saved?: ReadonlyMap<string, { sessionId?: string }>
): Map<string, string> {
  for (const [tabId, { sessionId }] of saved ?? []) {
    // Drafts saved before sessions were kept still name theirs in the host's first tab id.
    const session =
      sessionId ??
      (isStructuredAgentSessionHostTabId(tabId)
        ? tabId.slice(structuredAgentSessionHostTabId('').length)
        : undefined)
    if (session && !sessions.has(tabId)) {
      sessions.set(tabId, session)
    }
  }
  const listed = new Set(listedChats.map((chat) => chat.id))
  const tabOfSession = new Map(listedChats.map((chat) => [chat.sessionId, chat.id]))
  const reopened = new Map<string, string>()
  for (const [tabId, sessionId] of sessions) {
    const current = tabOfSession.get(sessionId)
    if (current !== undefined && !listed.has(tabId)) {
      reopened.set(tabId, current)
    }
  }
  return reopened
}
