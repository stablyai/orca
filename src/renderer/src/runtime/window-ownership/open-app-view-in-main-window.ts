import type { OpenInMainWindowRequest } from '../../../../shared/window-ownership/main-window-view-request'
import { openBotAutomation, openBotAutomations } from '@/components/bots/bot-automation-open'
import { isSettingsNavigationTarget } from '@/components/settings/navigation/settings-navigation-types'
import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { navigateFromRail, returnToTerminalView } from '@/components/app-rail/app-rail-navigation'
import { openSkillsAfterSettings } from './open-skills-after-settings'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'

function applyMainWindowViewRequest(
  request: OpenInMainWindowRequest,
  unsubs: (() => void)[]
): void {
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
      if (request.automationRunNavigation) {
        openBotAutomation(
          request.automationRunNavigation.hostId,
          request.automationRunNavigation.automationId,
          request.automationRunNavigation.runId
        )
      } else if (request.automationBotFilter) {
        openBotAutomations(request.automationBotFilter)
      } else {
        store.openAutomationsPage()
      }
      return
    case 'skills':
      openSkillsAfterSettings(unsubs, appStoreActions.openSkillsPage)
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
      navigateFromRail(() => {
        const current = useAppStore.getState()
        returnToTerminalView({ getState: useAppStore.getState, setState: useAppStore.setState })
        current.setSidebarBody('agents')
        if (!current.sidebarOpen) {
          current.setSidebarOpen(true)
        }
      })
      return
    case 'app-update':
      store.setUpdateCardCollapsed(false)
  }
}

/** Listen in the main window for app-wide views opened from secondary windows (project/workspace windows). */
export function installMainWindowViewRoutingListener(unsubs: (() => void)[]): void {
  if (!isMainWindow() || typeof window === 'undefined') {
    return
  }
  const open = (request: OpenInMainWindowRequest): void =>
    applyMainWindowViewRequest(request, unsubs)
  const onOpenMainView = window.api?.ui?.onOpenMainView
  if (onOpenMainView) {
    unsubs.push(onOpenMainView(open))
  }
  const consumePending = window.api?.ui?.consumePendingOpenMainView
  if (consumePending) {
    void consumePending()
      .then((pending) => {
        if (pending) {
          open(pending)
        }
      })
      .catch(() => {})
  }
}
