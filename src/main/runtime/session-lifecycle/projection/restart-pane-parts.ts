import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'

export function paneTerminalTab(
  tabs: RuntimeMobileSessionTabsSnapshot | undefined,
  tabId: string,
  leafId: string
) {
  return tabs?.tabs.find(
    (tab) => tab.type === 'terminal' && tab.parentTabId === tabId && tab.leafId === leafId
  )
}
