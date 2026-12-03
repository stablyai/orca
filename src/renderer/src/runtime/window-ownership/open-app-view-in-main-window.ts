import type { OpenInMainWindowRequest } from '../../../../shared/window-ownership/main-window-view-request'
import { isSettingsNavigationTarget } from '@/components/settings/navigation/settings-navigation-types'
import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store/index'

/** Route an app-wide surface request (Settings, Tasks, Automations, etc.) from a secondary window to main. */
export function routeAppViewToMainWindow(request: OpenInMainWindowRequest): void {
  const open = typeof window !== 'undefined' ? window.api?.ui?.openInMainWindow : undefined
  if (!open) {
    return
  }
  void open(request).catch((error: unknown) => {
    console.warn('[ownership] Failed to open view in main window:', error)
  })
}

function applyMainWindowViewRequest(request: OpenInMainWindowRequest): void {
  const store = useAppStore.getState()
  switch (request.view) {
    case 'settings':
      if (
        request.settingsTarget !== undefined &&
        isSettingsNavigationTarget(request.settingsTarget)
      ) {
        store.openSettingsTarget(request.settingsTarget)
      }
      store.openSettingsPage()
      return
    case 'tasks':
      store.openTaskPage()
      return
    case 'automations':
      store.openAutomationsPage()
      return
    case 'skills':
      store.openSkillsPage()
      return
    case 'artifacts':
      store.openArtifactsPage()
      return
    case 'mobile':
      store.openMobilePage()
      return
    case 'plugins':
      store.openPluginsPage()
      return
    case 'activity':
      store.openActivityPage()
  }
}

/** Listen in the main window for app-wide views opened from secondary windows (project/workspace windows). */
export function installMainWindowViewRoutingListener(unsubs: (() => void)[]): void {
  if (!isMainWindow() || typeof window === 'undefined') {
    return
  }
  const onOpenMainView = window.api?.ui?.onOpenMainView
  if (onOpenMainView) {
    unsubs.push(onOpenMainView(applyMainWindowViewRequest))
  }
  const consumePending = window.api?.ui?.consumePendingOpenMainView
  if (consumePending) {
    void consumePending()
      .then((pending) => {
        if (pending) {
          applyMainWindowViewRequest(pending)
        }
      })
      .catch(() => {})
  }
}
