import { botItemUidOfPaneKey } from '../../../../src/shared/bots/chats/bot-notification-pane-keys'
import { isBotGroupMemberSession } from '../../../../src/shared/bots/groups/bot-group-member-session'
import { parsePaneKey } from '../../../../src/shared/workspace-layout/stable-pane-id'
import { structuredSessionIdFromNotificationPane } from '../../../../src/shared/agent-session/view/structured-session-notification-pane'
import {
  BOT_ITEMS_OPEN_PANE_KEY,
  BOT_SETTINGS_OPEN_PANE_KEY
} from '../../bots/items/bot-items-page-host'
import { activeSessionTabOf } from './active-session-tab'
import type { MobileSessionTab } from './mobile-session-tabs'

// Keep native/web navigation’s pane lookup separate: importing the native sibling by name on web resolves back to the web file itself.
export function notificationPaneTab(tabs: readonly MobileSessionTab[], paneKey: string) {
  const sessionId = structuredSessionIdFromNotificationPane(paneKey)
  if (sessionId) {
    // A reused tab can still have the old session's legacy tab id after /clear.
    return tabs.find((tab) => tab.type === 'agent-session' && tab.sessionId === sessionId)
  }
  const pane = parsePaneKey(paneKey)
  if (!pane) {
    return undefined
  }
  const exact = tabs.find((tab) =>
    tab.type === 'terminal'
      ? (tab.parentTabId ?? tab.id) === pane.tabId && tab.leafId === pane.leafId
      : tab.type === 'agent-session' && tab.id === pane.tabId
  )
  if (exact) {
    return exact
  }
  // Moving a pane changes its parent tab. Only follow a unique leaf in this workspace.
  const moved = tabs.filter((tab) => tab.type === 'terminal' && tab.leafId === pane.leafId)
  return moved.length === 1 ? moved[0] : undefined
}

/** Items and Settings open over the chat, so their pane keys name none. */
export function opensBotItems(paneKey: string | null | undefined): boolean {
  return (
    paneKey === BOT_ITEMS_OPEN_PANE_KEY ||
    paneKey === BOT_SETTINGS_OPEN_PANE_KEY ||
    botItemUidOfPaneKey(paneKey) !== null
  )
}

/** The stored tab to paint before the host's snapshot: the named pane's, else the strip's active one.
 *  Null for a pane the strip lacks, and for a group member, whose tap opens its room. */
export function storedSessionTabForPane(
  tabs: readonly MobileSessionTab[],
  paneKey: string | null | undefined
): MobileSessionTab | null {
  if (!paneKey || opensBotItems(paneKey)) {
    return activeSessionTabOf(tabs)
  }
  const tab = notificationPaneTab(tabs, paneKey)
  return !tab || (tab.type === 'agent-session' && isBotGroupMemberSession(tab.sessionId))
    ? null
    : tab
}

/** A tab restored from the phone's copy may be closed by now, or hold another chat: /clear keeps its id. */
export function storedTabIsGone(
  tabId: string | null,
  stored: readonly MobileSessionTab[],
  live: readonly MobileSessionTab[]
): boolean {
  const before = stored.find((tab) => tab.id === tabId)
  if (!before) {
    return false
  }
  const now = live.find((tab) => tab.id === tabId)
  return (
    !now ||
    (before.type === 'agent-session' &&
      now.type === 'agent-session' &&
      before.sessionId !== now.sessionId)
  )
}
