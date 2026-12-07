import { emulatorPaneBindingOfTab } from '../../../../../shared/emulator/emulator-pane-binding'

type SimulatorTabReference = {
  id: string
  contentType: string
  entityId?: string
}

export function shouldShutdownSimulatorForPaneUnmountFromTabs(
  tabs: SimulatorTabReference[],
  tabId?: string
): boolean {
  // Extra panes hold their own devices; only primary panes keep the workspace's session.
  const simulatorTabs = tabs.filter(
    (tab) => tab.contentType === 'simulator' && !emulatorPaneBindingOfTab(tab)
  )
  if (tabId && simulatorTabs.some((tab) => tab.id === tabId)) {
    return false
  }
  return simulatorTabs.length === 0
}
