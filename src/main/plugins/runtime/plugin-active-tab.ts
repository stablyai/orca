import type { RuntimeMobileSessionTabsSnapshot } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { resolveMobileSessionActiveTab } from '../../runtime/session-tabs/layout/mobile-session-tab-selection'
import type { PluginActiveTab } from '../workers/host-api/plugin-workspace-projection'

/**
 * The tab in front of a workspace's published tab list, resolved as Orca resolves it for paired
 * clients: the focused group's active tab, and for a split terminal its focused pane. Null when
 * the list is unknown or the tab in front is neither a terminal nor a native chat.
 */
export function pluginActiveTab(
  snapshot: RuntimeMobileSessionTabsSnapshot | undefined
): PluginActiveTab | null {
  const tab = snapshot ? resolveMobileSessionActiveTab(snapshot, snapshot.tabs) : null
  if (tab?.type === 'terminal') {
    // The same `tabId:leafId` form as the pane key of each listed terminal.
    return { type: 'terminal', paneKey: `${tab.parentTabId}:${tab.leafId}` }
  }
  if (tab?.type === 'agent-session') {
    return { type: 'agent-session', sessionId: tab.sessionId }
  }
  return null
}
