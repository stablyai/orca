import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'

/** The pane's terminal row: whether it is the active tab now, and its view mode after the stop, which may change it. */
export function paneTerminalView(
  snapshots: ReadonlyMap<string, RuntimeMobileSessionTabsSnapshot>,
  worktreeId: string,
  tabId: string,
  leafId: string
) {
  const read = () =>
    snapshots
      .get(worktreeId)
      ?.tabs.find(
        (tab) => tab.type === 'terminal' && tab.parentTabId === tabId && tab.leafId === leafId
      )
  const shown = read()
  return {
    wasActive: shown?.type === 'terminal' && shown.isActive === true,
    viewModeNow: () => {
      const tab = read() ?? shown
      return tab?.type === 'terminal' ? tab.viewMode : undefined
    }
  }
}
