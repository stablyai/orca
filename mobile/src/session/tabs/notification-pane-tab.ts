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
    return tabs.find(
      (tab) =>
        tab.type === 'terminal' &&
        (tab.terminal === paneKey || tab.id === paneKey || tab.agentStatus?.paneKey === paneKey)
    )
  }
  return tabs.find((tab) =>
    tab.type === 'terminal'
      ? (tab.parentTabId ?? tab.id) === pane.tabId && tab.leafId === pane.leafId
      : tab.type === 'agent-session' && tab.id === pane.tabId
  )
}
