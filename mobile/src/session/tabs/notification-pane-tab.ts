import { isBotGroupMemberSession } from '../../../../src/shared/bots/groups/bot-group'
import { parsePaneKey } from '../../../../src/shared/workspace-layout/stable-pane-id'
import { structuredSessionIdFromNotificationPane } from '../../../../src/shared/agent-session/view/structured-session-notification-pane'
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
  return tabs.find((tab) =>
    tab.type === 'terminal'
      ? (tab.parentTabId ?? tab.id) === pane.tabId && tab.leafId === pane.leafId
      : tab.type === 'agent-session' && tab.id === pane.tabId
  )
}

/** Cached tab to paint before the host's live snapshot lands: the named pane when routed to one
 *  (null if absent or a group member whose tap opens its room), else the strip's active tab. */
export function storedSessionTabForPane(
  tabs: readonly MobileSessionTab[],
  paneKey: string | null | undefined
): MobileSessionTab | null {
  const requested = paneKey?.trim()
  if (!requested) {
    return activeSessionTabOf(tabs)
  }
  const target = notificationPaneTab(tabs, requested)
  if (!target) {
    return null
  }
  if (target.type === 'agent-session' && isBotGroupMemberSession(target.sessionId)) {
    return null
  }
  return target
}
