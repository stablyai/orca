import { TOGGLE_QUICK_COMMANDS_MENU_EVENT } from '@/lib/terminal/quick-commands/quick-commands-menu-events'
import { TOGGLE_WORKSPACE_BOARD_EVENT } from '@/components/sidebar/workspace-board/surface/useWorkspaceBoardPanel'
import { activateTabNumberShortcut } from '@/lib/keyboard/tab-number-shortcuts'
import { emitCmdJRowIndexJump } from '@/lib/workspace/search/palette/cmd-j-row-index-jump'
import { getVisibleWorktreeShortcutTargets } from '@/components/sidebar/worktree-list/listing/visible-worktrees'
import {
  invalidateWorkspaceNavigation,
  navigateWithActivation
} from '@/lib/workspace/activation/deferred-workspace-navigation'
import { focusWindowByKey } from '@/lib/workspace/ownership/window-ownership-client'
import { selectWorkspaceByHostTarget } from '@/store/workspaces/selection/workspace-host-target'
import { hostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import { isWorktreeRetiredByRemoval } from '../../../../shared/worktree/removal/removal-visibility'
import { getDeleteStateForWorktreeHost } from '@/components/sidebar/workspace-actions/deletion/worktree-delete-state-host-match'
import { isGitRepoKind } from '../../../../shared/repository/repo-kind'
import { runBuiltInOrReplacement } from '@/lib/plugins/commands/plugin-command-replacements'
import { useAppStore } from '../../store/index'
import { showWorkspaceListThen } from '../../components/app-rail/app-rail-navigation'
import { isWorkspaceBoardAvailable } from '../../../../shared/settings/workspace-board-availability'
import { toggleAgentDashboardFromShortcut } from './agent-dashboard-command'
import { openNewWorkspaceFromShortcut } from './new-workspace-command'
import { toggleQuickOpenFromShortcut } from './quick-open-command'
import { selectWorktreeCreationSurfaceShown } from '@/lib/workspace/creation/worktree-creation-surface'
import { canNavigateWorktreeHistory } from '../../app-shell/chrome/titlebar-worktree-history-controls'
import { moveActiveTabToNewWindow } from '@/lib/workspace/ownership/move-active-tab-to-new-window'
import { isModalBackdropShown } from '@/lib/overlay-interaction/visible-overlay'

export function toggleQuickCommandsMenuFromShortcut(): void {
  window.dispatchEvent(new CustomEvent(TOGGLE_QUICK_COMMANDS_MENU_EVENT))
}

export function openWorkspaceBoardFromShortcut(): void {
  const store = useAppStore.getState()
  if (store.activeView === 'settings' || !isWorkspaceBoardAvailable(store.settings)) {
    return
  }
  runBuiltInOrReplacement('workspace.openBoard', () => {
    const toggleBoard = (): void => {
      window.dispatchEvent(new CustomEvent(TOGGLE_WORKSPACE_BOARD_EVENT))
    }
    if (showWorkspaceListThen(useAppStore, toggleBoard)) {
      return
    }
    store.setSidebarOpen(true)
    toggleBoard()
  })
}

export function toggleAgentDashboardFromWindowShortcut(): void {
  toggleAgentDashboardFromShortcut(useAppStore.getState(), () => {
    void window.api.dashboard.openPopout()
  })
}

export function openTasksFromShortcut(): void {
  const store = useAppStore.getState()
  if (store.activeView === 'settings' || !store.repos.some((repo) => isGitRepoKind(repo))) {
    return
  }
  runBuiltInOrReplacement('view.tasks', () => store.openTaskPage())
}

export function jumpToWorktreeIndexFromShortcut(index: number, signal?: AbortSignal): void {
  const store = useAppStore.getState()
  // Route Cmd+J digits to palette recents because main already prevented their native input.
  if (store.activeModal === 'worktree-palette') {
    emitCmdJRowIndexJump(index)
    return
  }
  if (store.activeView !== 'terminal') {
    return
  }
  const visibleTargets = getVisibleWorktreeShortcutTargets()
  const target = visibleTargets[index]
  if (target) {
    if (target.focusWindowKey) {
      invalidateWorkspaceNavigation()
      void focusWindowByKey(target.focusWindowKey)
      return
    }
    const hostId =
      target.executionHostId ?? store.getKnownWorktreeById(target.id)?.hostId ?? 'local'
    const destination = hostWorktreeTarget({ id: target.id, hostId })
    const isCurrent = () => {
      const state = useAppStore.getState()
      const row = selectWorkspaceByHostTarget(state, destination)
      return (
        !signal?.aborted &&
        !!row &&
        !isWorktreeRetiredByRemoval(row) &&
        !getDeleteStateForWorktreeHost(row, state.deleteStateByWorktreeId)?.isDeleting
      )
    }
    navigateWithActivation(({ activateAndRevealWorkspace }) => {
      activateAndRevealWorkspace(target.id, {
        navigationIntent: 'user-open',
        // Why: the digit addresses a workspace-list row, so show the list it acted on.
        showWorkspaceList: true,
        executionHostId: hostId
      })
    }, isCurrent)
  }
}

export function jumpToTabIndexFromShortcut(index: number): void {
  // Why: main already consumed the key, so drop it while Cmd+J or any modal covers the tabs.
  if (useAppStore.getState().activeModal === 'worktree-palette' || isModalBackdropShown()) {
    return
  }
  activateTabNumberShortcut(index)
}

export function navigateWorktreeHistoryFromShortcut(
  direction: 'back' | 'forward',
  signal?: AbortSignal
): void {
  const store = useAppStore.getState()
  // Why: mirror the title-bar arrows and in-renderer shortcut availability across all platforms.
  if (selectWorktreeCreationSurfaceShown(store) || !canNavigateWorktreeHistory(store)) {
    return
  }
  if (direction === 'back') {
    runBuiltInOrReplacement('worktree.history.back', () => store.goBackWorktree(signal))
  } else {
    runBuiltInOrReplacement('worktree.history.forward', () => store.goForwardWorktree(signal))
  }
}

export function registerWorkspaceShortcutIpcBridge(unsubs: (() => void)[]): void {
  unsubs.push(
    window.api.ui.onToggleQuickOpen(() => {
      toggleQuickOpenFromShortcut(useAppStore.getState())
    })
  )
  unsubs.push(window.api.ui.onToggleQuickCommandsMenu(toggleQuickCommandsMenuFromShortcut))
  unsubs.push(
    window.api.ui.onOpenNewWorkspace(() => {
      openNewWorkspaceFromShortcut(useAppStore.getState())
    })
  )
  if (window.api.ui.onOpenWorkspaceBoard) {
    unsubs.push(window.api.ui.onOpenWorkspaceBoard(openWorkspaceBoardFromShortcut))
  }
  if (window.api.ui.onToggleAgentDashboard) {
    unsubs.push(window.api.ui.onToggleAgentDashboard(toggleAgentDashboardFromWindowShortcut))
  }
  unsubs.push(window.api.ui.onOpenTasks(openTasksFromShortcut))
  const controller = new AbortController()
  unsubs.push(
    () => controller.abort(),
    window.api.ui.onJumpToWorktreeIndex((index) =>
      jumpToWorktreeIndexFromShortcut(index, controller.signal)
    )
  )
  unsubs.push(window.api.ui.onJumpToTabIndex(jumpToTabIndexFromShortcut))
  unsubs.push(
    window.api.ui.onWorktreeHistoryNavigate((direction) =>
      navigateWorktreeHistoryFromShortcut(direction, controller.signal)
    )
  )

  unsubs.push(window.api.ui.onMoveActiveTabToNewWindow(moveActiveTabToNewWindow))

  unsubs.push(
    window.api.ui.onToggleStatusBar(() => {
      const store = useAppStore.getState()
      store.setStatusBarVisible(!store.statusBarVisible)
    })
  )
}
