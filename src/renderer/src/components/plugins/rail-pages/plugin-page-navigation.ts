import { leaveSettingsThen } from '@/components/settings/page/settings-leave-guard'
import { routeAppViewToMainWindow } from '@/lib/workspace/ownership/route-app-view-to-main-window'
import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store/index'
import { setPluginPageRoute } from '@/store/plugins/navigation/plugin-page-route'

/** Opens a plugin's page in the main window, after Settings' discard check. */
export function openPluginPage(tabKey: string): void {
  if (!isMainWindow()) {
    routeAppViewToMainWindow({ view: 'plugins', pluginPage: tabKey })
    return
  }
  void leaveSettingsThen(
    () => useAppStore.getState().activeView === 'settings',
    () => showPluginPage(tabKey)
  )
}

/** Shows the page at once, leaving Settings as `orca plugin open` does for a panel. */
export function showPluginPage(tabKey: string): void {
  if (useAppStore.getState().activeView === 'settings') {
    useAppStore.getState().closeSettingsPage()
  }
  useAppStore.getState().openPluginsPage()
  // After, since opening the Plugins view shows its catalog.
  setPluginPageRoute(tabKey)
}

export function closePluginPage(): void {
  useAppStore.getState().closePluginsPage()
}

/** The page no longer exists: forget it, so coming back to the Plugins view shows the catalog. */
export function leaveMissingPluginPage(): void {
  setPluginPageRoute(null)
  closePluginPage()
}
