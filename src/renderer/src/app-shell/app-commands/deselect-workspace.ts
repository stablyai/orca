import { navigateFromRail, returnToTerminalView } from '@/components/app-rail/app-rail-navigation'
import { preserveSidebarWorktreePosition } from '@/components/sidebar/workspace-actions/sleep/sleep-worktree-sidebar-position'
import {
  isSecondarySidebarWindow,
  isSingleWorkspaceWindow
} from '@/lib/workspace/ownership/window-ownership-client'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'

// The landing page is absent in scoped windows. Leave the creation panel's selection alone.
export function canDeselectWorkspace(
  state: Pick<AppState, 'activeWorktreeId' | 'activePendingCreationId' | 'startupSessionHydrated'>
): boolean {
  return (
    state.startupSessionHydrated &&
    state.activeWorktreeId !== null &&
    state.activePendingCreationId === null &&
    !isSingleWorkspaceWindow() &&
    !isSecondarySidebarWindow()
  )
}

export function deselectWorkspace(): void {
  const { activeWorktreeId, activeWorkspaceExecutionHostId } = useAppStore.getState()
  // Only a completed deselection unmounts Settings. A stale target must leave its drafts intact.
  const leave = (): void => {
    const state = useAppStore.getState()
    if (
      !activeWorktreeId ||
      !canDeselectWorkspace(state) ||
      state.activeWorktreeId !== activeWorktreeId ||
      state.activeWorkspaceExecutionHostId !== activeWorkspaceExecutionHostId
    ) {
      return
    }
    const restore = preserveSidebarWorktreePosition(activeWorktreeId)
    returnToTerminalView({ getState: useAppStore.getState, setState: useAppStore.setState })
    appStoreActions.setActiveWorktree(null)
    restore()
  }
  navigateFromRail(leave, 'on-unmount')
}
