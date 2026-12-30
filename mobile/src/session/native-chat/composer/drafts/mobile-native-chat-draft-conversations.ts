import {
  isStructuredAgentSessionHostTabId,
  structuredAgentSessionHostTabId
} from '../../../../../../src/shared/agent-session/view/structured-agent-session-host-tab-id'
import type { MobileSessionTab } from '../../../tabs/mobile-session-tabs'
import {
  listedChatsOf,
  sharedTerminals,
  type MobileNativeChatListedChat
} from './mobile-native-chat-draft-tab-ownership'
import type { MobileNativeChatSavedDraft } from './mobile-native-chat-saved-drafts'

/** Which conversation each tab of a workspace shows, so its unsent text follows it to a new tab. */
export type DraftConversations = {
  listedChats: readonly MobileNativeChatListedChat[]
  // Every open tab: one that names no conversation right now keeps its text too.
  openTabs: ReadonlySet<string>
  // By tab id, tabs no longer listed included.
  sessions: Map<string, string>
  // By tab id, how long the text of one closed by Mark as done waits for its thread to be opened again.
  keptUntil: Map<string, number>
}

export const newDraftConversations = (): DraftConversations => ({
  listedChats: [],
  openTabs: new Set(),
  sessions: new Map(),
  keptUntil: new Map()
})

export function setOpenDraftTabs(
  conversations: DraftConversations,
  tabs: readonly MobileSessionTab[]
): void {
  conversations.listedChats = listedChatsOf(tabs)
  conversations.openTabs = new Set(tabs.map((tab) => tab.id))
}

export function recordDraftConversations(
  { sessions }: DraftConversations,
  tabs: readonly MobileSessionTab[]
): void {
  // Known to have none of its own, so a draft saved before can't say otherwise.
  sharedTerminals(tabs).forEach((id) => sessions.set(id, ''))
  const chats = listedChatsOf(tabs)
  for (const { id, sessionId } of chats) {
    sessions.set(id, sessionId)
  }
  // An open tab whose agent quit has none either, once another open tab took its session over.
  const naming = new Set(chats.map((chat) => chat.id))
  const named = new Set(chats.map((chat) => chat.sessionId))
  for (const { id } of tabs) {
    if (!naming.has(id) && named.has(sessions.get(id) ?? '')) {
      sessions.set(id, '')
    }
  }
}

/** Unlisted tabs whose chat is listed under another id, with that id. */
export function reopenedTabs(
  { listedChats, openTabs, sessions }: DraftConversations,
  tabIds: Iterable<string> = sessions.keys()
): Map<string, string> {
  const tabOfSession = new Map(listedChats.map((chat) => [chat.sessionId, chat.id]))
  const reopened = new Map<string, string>()
  for (const tabId of tabIds) {
    const current = tabOfSession.get(sessions.get(tabId) ?? '')
    if (current !== undefined && !openTabs.has(tabId)) {
      reopened.set(tabId, current)
    }
  }
  return reopened
}

export const tabsKeptAfterClosing = ({ keptUntil }: DraftConversations): string[] =>
  [...keptUntil].flatMap(([tabId, until]) => (until > Date.now() ? [tabId] : []))

export function rememberSavedConversations(
  { sessions, keptUntil }: DraftConversations,
  saved: ReadonlyMap<string, MobileNativeChatSavedDraft>
): void {
  for (const [tabId, draft] of saved) {
    if (draft.keptUntil && !keptUntil.has(tabId)) {
      keptUntil.set(tabId, draft.keptUntil)
    }
    // Drafts saved before sessions were kept still name theirs in the host's first tab id.
    const session =
      draft.sessionId ??
      (isStructuredAgentSessionHostTabId(tabId)
        ? tabId.slice(structuredAgentSessionHostTabId('').length)
        : undefined)
    if (session && !sessions.has(tabId)) {
      sessions.set(tabId, session)
    }
  }
}

export function withDraftConversation(
  { sessions, keptUntil }: DraftConversations,
  tabId: string,
  draft: MobileNativeChatSavedDraft
): MobileNativeChatSavedDraft {
  const sessionId = sessions.get(tabId)
  const until = keptUntil.get(tabId)
  return sessionId || until
    ? { ...(sessionId ? { sessionId } : {}), ...(until ? { keptUntil: until } : {}), ...draft }
    : draft
}
