import { parsePaneKey } from '../../../../src/shared/workspace-layout/stable-pane-id'
import { structuredSessionIdFromNotificationPane } from '../../../../src/shared/agent-session/view/structured-session-notification-pane'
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

// An item may only select a mounted tab. Keep this key opaque to notification history reveal.
const LIVE_ITEM = 'live-item:'
export const liveItemPaneKey = (key: string) => LIVE_ITEM + key
export function liveItemTab(tabs: readonly MobileSessionTab[], key: string) {
  if (!key.startsWith(LIVE_ITEM)) {
    return undefined
  }
  const target = key.slice(LIVE_ITEM.length)
  const matches = tabs.filter((tab) => notificationPaneTab([tab], target))
  const tab = matches[0]
  return matches.length === 1 &&
    tab &&
    (tab.type === 'agent-session' || (tab.type === 'terminal' && tab.terminal))
    ? tab
    : null
}
