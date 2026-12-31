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
import { hasUnsavedComposerContent } from './mobile-native-chat-saved-draft-fit'
import type { MobileNativeChatSavedDraft } from './mobile-native-chat-saved-drafts'

const KEPT_AFTER_CLOSING_MS = 30 * 24 * 60 * 60 * 1000
const KEPT_CLOSED_TABS = 20

/** Which conversation each tab of a workspace shows, so its unsent text follows it to a new tab. */
export type DraftConversations = {
  listedChats: readonly MobileNativeChatListedChat[]
  // Every open tab: one that names no conversation right now keeps its text too.
  openTabs: ReadonlySet<string>
  // By tab id, tabs no longer listed included.
  sessions: Map<string, string>
  // By tab id, when it was first missing with something unsent, which waits for its conversation to be opened again.
  closedAt: Map<string, number>
  // Tabs the user closed here, whose text goes with them, and whether a list has come without each.
  closedHere: Map<string, boolean>
}

export const newDraftConversations = (): DraftConversations => ({
  listedChats: [],
  openTabs: new Set(),
  sessions: new Map(),
  closedAt: new Map(),
  closedHere: new Map()
})

export function setOpenDraftTabs(
  conversations: DraftConversations,
  tabs: readonly MobileSessionTab[]
): void {
  conversations.listedChats = listedChatsOf(tabs)
  conversations.openTabs = new Set(tabs.map((tab) => tab.id))
  conversations.openTabs.forEach((id) => conversations.closedAt.delete(id))
  // One listed again after it was gone was opened again; until then the close is still under way.
  for (const [id, gone] of conversations.closedHere) {
    if (!conversations.openTabs.has(id)) {
      conversations.closedHere.set(id, true)
    } else if (gone) {
      conversations.closedHere.delete(id)
    }
  }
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

/** Of the closed tabs `holding` something unsent, the last ones whose conversation can come back in another tab. */
export function closedTabsToKeep(
  { sessions, closedAt, closedHere }: DraftConversations,
  holding: readonly string[]
): string[] {
  const now = Date.now()
  const closed = holding.filter((id) => sessions.get(id) && !closedHere.has(id))
  closed.forEach((id) => closedAt.set(id, closedAt.get(id) ?? now))
  const since = (id: string) => closedAt.get(id)!
  return closed
    .filter((id) => now - since(id) < KEPT_AFTER_CLOSING_MS)
    .sort((a, b) => since(b) - since(a))
    .slice(0, KEPT_CLOSED_TABS)
}

export const tabsWithContent = (
  drafts: ReadonlyMap<string, MobileNativeChatSavedDraft>
): string[] =>
  [...drafts].flatMap(([tabId, draft]) => (hasUnsavedComposerContent(draft) ? [tabId] : []))

export function rememberSavedConversations(
  { sessions, openTabs, closedAt }: DraftConversations,
  saved: ReadonlyMap<string, MobileNativeChatSavedDraft>
): void {
  for (const [tabId, draft] of saved) {
    if (draft.closedAt && !closedAt.has(tabId) && !openTabs.has(tabId)) {
      closedAt.set(tabId, draft.closedAt)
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
  { sessions, closedAt }: DraftConversations,
  tabId: string,
  draft: MobileNativeChatSavedDraft
): MobileNativeChatSavedDraft {
  const sessionId = sessions.get(tabId)
  const closed = closedAt.get(tabId)
  return sessionId
    ? { sessionId, ...(closed === undefined ? {} : { closedAt: closed }), ...draft }
    : draft
}
