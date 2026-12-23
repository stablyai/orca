import { returnToTerminalView } from '@/components/app-rail/app-rail-navigation'
import {
  selectRailPageHidesWorkspaceList,
  showsWorkspaceSidebarForView
} from '@/components/app-rail/app-rail-layout'
import {
  isBotWindow,
  isProjectWindow,
  isSingleWorkspaceWindow
} from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '../../store/index'
import type { KeybindingActionId } from '../../../../shared/keybindings/types'

type ActiveView = ReturnType<typeof useAppStore.getState>['activeView']

/** The sidebar.activity.toggle body, split out of app-command-handlers for the max-lines budget. */
export function runActivityToggleShortcut(
  activeView: ActiveView,
  claim: (actionId: KeybindingActionId, run: () => void) => boolean
): boolean {
  const store = useAppStore.getState()
  // Settings hides the workspace sidebar; the view.tasks handler bails the same way.
  if (activeView === 'settings') {
    return false
  }
  // Scoped windows force the Workspaces body and gate Activity off, so leave the chord to fall through.
  if (isProjectWindow() || isBotWindow() || isSingleWorkspaceWindow()) {
    return false
  }
  // The layout hides the list on rail pages and full-page space/activity views; those views cannot show Activity.
  const sidebarHiddenByView =
    !showsWorkspaceSidebarForView(store.activeView) || selectRailPageHidesWorkspaceList(store)
  if (
    (store.sidebarBody ?? 'workspaces') === 'agents' &&
    store.sidebarOpen &&
    // A hidden sidebar is not showing the saved Activity body; leave that path to the rail navigation.
    !sidebarHiddenByView
  ) {
    return claim('sidebar.activity.toggle', () => store.setSidebarBody('workspaces'))
  }
  return claim('sidebar.activity.toggle', () => {
    if (sidebarHiddenByView) {
      returnToTerminalView({ getState: useAppStore.getState, setState: useAppStore.setState })
    }
    store.setSidebarBody('agents')
    if (!store.sidebarOpen) {
      store.setSidebarOpen(true)
    }
  })
}
