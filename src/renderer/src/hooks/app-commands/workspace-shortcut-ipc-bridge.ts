import { getChildWorktreeComposerData } from '@/components/sidebar/workspace-actions/context-menu/worktree-context-menu-policy'
import { getDeleteStateForWorktreeHost } from '@/components/sidebar/workspace-actions/deletion/worktree-delete-state-host-match'
import { findWorktreeById, getWorktreeLookupIndex } from '@/store/github/refresh/worktree-refresh'
import { parseWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { TOGGLE_QUICK_COMMANDS_MENU_EVENT } from '@/lib/terminal/quick-commands/quick-commands-menu-events'
import { TOGGLE_WORKSPACE_BOARD_EVENT } from '@/components/sidebar/workspace-board/surface/useWorkspaceBoardPanel'
import { activateTabNumberShortcut } from '@/lib/keyboard/tab-number-shortcuts'
import { emitCmdJRowIndexJump } from '@/lib/workspace/search/palette/cmd-j-row-index-jump'
import { getVisibleWorktreeShortcutTargets } from '@/components/sidebar/worktree-list/listing/visible-worktrees'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { focusWindowByKey } from '@/lib/workspace/ownership/window-ownership-client'
import { buildProjectWindowComposerModalData } from '@/lib/workspace/creation/project-window-create-target'
import { isGitRepoKind } from '../../../../shared/repository/repo-kind'
import { runBuiltInOrReplacement } from '@/lib/plugins/commands/plugin-command-replacements'
import { useAppStore } from '../../store/index'
import { showWorkspaceListThen } from '../../components/app-rail/app-rail-navigation'
import { isWorkspaceBoardAvailable } from '../../../../shared/settings/workspace-board-availability'
import { toggleAgentDashboardFromShortcut } from './agent-dashboard-command'
import {
  openNewWorkspaceFromShortcut,
  resolveSelectedChildWorktreeParent
} from './new-workspace-command'
import { toggleQuickOpenFromShortcut } from './quick-open-command'
import { selectWorktreeCreationSurfaceShown } from '@/lib/workspace/creation/worktree-creation-surface'
import { canNavigateWorktreeHistory } from '../../app-shell/chrome/titlebar-worktree-history-controls'
import { registerUnmountedWorkspaceCycleShortcutListener } from './unmounted-workspace-cycle-shortcut'
import { moveActiveTabToNewWindow } from '@/lib/workspace/ownership/move-active-tab-to-new-window'
import { isModalBackdropShown } from '@/lib/overlay-interaction/visible-overlay'

export function toggleQuickCommandsMenuFromShortcut(): void {
  window.dispatchEvent(new CustomEvent(TOGGLE_QUICK_COMMANDS_MENU_EVENT))
}

export function openWorkspaceFromShortcut(asChild = false): void {
  const state = useAppStore.getState()
  if (!asChild) {
    return openNewWorkspaceFromShortcut(state)
  }
  if (state.activeModal !== 'none' || isModalBackdropShown()) {
    return
  }
  const focused = document.activeElement
  const sidebar =
    focused instanceof HTMLElement && focused.matches('[data-worktree-sidebar]')
      ? focused.dataset
      : null
  const id = sidebar ? sidebar.selectedWorktreeId : state.activeWorktreeId
  if (!id || parseWorkspaceKey(id)?.type === 'folder') {
    return
  }
  const parent = sidebar
    ? resolveSelectedChildWorktreeParent(
        getWorktreeLookupIndex(state).byId.get(id)?.owners,
        sidebar.selectedWorktreeOwner,
        sidebar.selectedWorktreeHostKey
      )
    : findWorktreeById(state, id)
  if (!parent || getDeleteStateForWorktreeHost(parent, state.deleteStateByWorktreeId)?.isDeleting) {
    return
  }
  const data = getChildWorktreeComposerData(state, parent, null)
  if (data) {
    const projectWindowData = buildProjectWindowComposerModalData(
      { repos: state.repos, projectHostSetups: state.projectHostSetups },
      'shortcut'
    )
    state.openModal('new-workspace-composer', {
      ...(projectWindowData ?? data),
      ...(projectWindowData ? { initialParentWorktreeId: data.initialParentWorktreeId } : {}),
      telemetrySource: 'shortcut'
    })
  }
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

export function jumpToWorktreeIndexFromShortcut(index: number): void {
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
      void focusWindowByKey(target.focusWindowKey)
      return
    }
    activateAndRevealWorkspace(target.id, {
      navigationIntent: 'user-open',
      // Why: the digit addresses a workspace-list row, so show the list it acted on.
      showWorkspaceList: true,
      ...(target.executionHostId ? { executionHostId: target.executionHostId } : {})
    })
  }
}

export function jumpToTabIndexFromShortcut(index: number): void {
  // Why: main already consumed the key, so drop it while Cmd+J or any modal covers the tabs.
  if (useAppStore.getState().activeModal === 'worktree-palette' || isModalBackdropShown()) {
    return
  }
  activateTabNumberShortcut(index)
}

export function navigateWorktreeHistoryFromShortcut(direction: 'back' | 'forward'): void {
  const store = useAppStore.getState()
  // Why: mirror the title-bar arrows and in-renderer shortcut availability across all platforms.
  if (selectWorktreeCreationSurfaceShown(store) || !canNavigateWorktreeHistory(store)) {
    return
  }
  if (direction === 'back') {
    runBuiltInOrReplacement('worktree.history.back', () => store.goBackWorktree())
  } else {
    runBuiltInOrReplacement('worktree.history.forward', () => store.goForwardWorktree())
  }
}

export function registerWorkspaceShortcutIpcBridge(unsubs: (() => void)[]): void {
  unsubs.push(registerUnmountedWorkspaceCycleShortcutListener())
  unsubs.push(
    window.api.ui.onToggleQuickOpen(() => {
      toggleQuickOpenFromShortcut(useAppStore.getState())
    })
  )
  unsubs.push(window.api.ui.onToggleQuickCommandsMenu(toggleQuickCommandsMenuFromShortcut))
  unsubs.push(window.api.ui.onOpenNewWorkspace(openWorkspaceFromShortcut))
  if (window.api.ui.onOpenWorkspaceBoard) {
    unsubs.push(window.api.ui.onOpenWorkspaceBoard(openWorkspaceBoardFromShortcut))
  }
  if (window.api.ui.onToggleAgentDashboard) {
    unsubs.push(window.api.ui.onToggleAgentDashboard(toggleAgentDashboardFromWindowShortcut))
  }
  unsubs.push(window.api.ui.onOpenTasks(openTasksFromShortcut))
  unsubs.push(window.api.ui.onJumpToWorktreeIndex(jumpToWorktreeIndexFromShortcut))
  unsubs.push(window.api.ui.onJumpToTabIndex(jumpToTabIndexFromShortcut))
  unsubs.push(window.api.ui.onWorktreeHistoryNavigate(navigateWorktreeHistoryFromShortcut))

  unsubs.push(window.api.ui.onMoveActiveTabToNewWindow(moveActiveTabToNewWindow))

  unsubs.push(
    window.api.ui.onToggleStatusBar(() => {
      const store = useAppStore.getState()
      store.setStatusBarVisible(!store.statusBarVisible)
    })
  )
}
