import { returnToTerminalView } from '@/components/app-rail/app-rail-navigation'
import { selectRailPageHidesWorkspaceList } from '@/components/app-rail/app-rail-layout'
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
  if (
    (store.sidebarBody ?? 'workspaces') === 'agents' &&
    store.sidebarOpen &&
    // A rail page hides the list, so its saved Activity body is not visible; leave that path to the rail navigation.
    !selectRailPageHidesWorkspaceList(store)
  ) {
    return claim('sidebar.activity.toggle', () => store.setSidebarBody('workspaces'))
  }
  return claim('sidebar.activity.toggle', () => {
    if (selectRailPageHidesWorkspaceList(store)) {
      returnToTerminalView({ getState: useAppStore.getState, setState: useAppStore.setState })
    }
    store.setSidebarBody('agents')
    if (!store.sidebarOpen) {
      store.setSidebarOpen(true)
    }
  })
}
