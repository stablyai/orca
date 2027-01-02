import { TOGGLE_QUICK_COMMANDS_MENU_EVENT } from '@/lib/terminal/quick-commands/quick-commands-menu-events'
import { TOGGLE_WORKSPACE_BOARD_EVENT } from '@/components/sidebar/workspace-board/surface/useWorkspaceBoardPanel'
import { activateTabNumberShortcut } from '@/lib/keyboard/tab-number-shortcuts'
import { activateBotNumberShortcut } from '@/lib/keyboard/bot-number-shortcuts'
import { emitCmdJRowIndexJump } from '@/lib/workspace/search/palette/cmd-j-row-index-jump'
import { getVisibleWorktreeShortcutTargets } from '@/components/sidebar/worktree-list/listing/visible-worktrees'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { focusWindowByKey } from '@/lib/workspace/ownership/window-ownership-client'
import { isGitRepoKind } from '#shared/repository/repo-kind'
import { runBuiltInOrReplacement } from '@/lib/plugins/commands/plugin-command-replacements'
import { useAppStore } from '@/store/index'
import { leaveRailPageForWorkspaces } from '@/components/app-rail/app-rail-navigation'
import { isWorkspaceBoardAvailable } from '#shared/settings/workspace-board-availability'
import { toggleAgentDashboardFromShortcut } from './agent-dashboard-command'
import { openNewWorkspaceFromShortcut } from './new-workspace-command'
import { toggleQuickOpenFromShortcut } from './quick-open-command'
import {
  requestStartPageProjectShortcut,
  START_PAGE_PROJECT_DIGITS
} from '@/lib/workspace/creation/start-page-project-shortcut'
import {
  selectGroupIdBehindStartPage,
  selectPendingCreationShown
} from '@/lib/workspace/creation/worktree-creation-surface'
import { selectStartPageShown, shownStartPage } from '@/store/slices/ui/start-page-state'
import { canNavigateWorktreeHistory } from '@/app-shell/chrome/titlebar-worktree-history-controls'
import { registerUnmountedWorkspaceCycleShortcutListener } from './unmounted-workspace-cycle-shortcut'
import { moveActiveTabToNewWindow } from '@/lib/workspace/ownership/move-active-tab-to-new-window'
import { isModalBackdropShown } from '@/lib/overlay-interaction/visible-overlay'

export function toggleQuickCommandsMenuFromShortcut(): void {
  window.dispatchEvent(new CustomEvent(TOGGLE_QUICK_COMMANDS_MENU_EVENT))
}

export function openWorkspaceBoardFromShortcut(): void {
  const store = useAppStore.getState()
  if (
    store.activeView === 'settings' ||
    isModalBackdropShown() ||
    !isWorkspaceBoardAvailable(store.settings)
  ) {
    return
  }
  runBuiltInOrReplacement('workspace.openBoard', () => {
    leaveRailPageForWorkspaces(useAppStore)
    window.dispatchEvent(new CustomEvent(TOGGLE_WORKSPACE_BOARD_EVENT))
  })
}

export function toggleAgentDashboardFromWindowShortcut(): void {
  toggleAgentDashboardFromShortcut(useAppStore.getState(), () => {
    void window.api.dashboard.openPopout()
  })
}

export function openTasksFromShortcut(): void {
  const store = useAppStore.getState()
  if (
    store.activeView === 'settings' ||
    isModalBackdropShown() ||
    !store.repos.some((repo) => isGitRepoKind(repo))
  ) {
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
  // Why: main already consumed the key, so a dialog can't claim it; don't switch workspaces behind it.
  if (store.activeView !== 'terminal' || isModalBackdropShown()) {
    return
  }
  const digit = START_PAGE_PROJECT_DIGITS[index]
  if (digit && requestStartPageProjectShortcut(shownStartPage(store.startPages), digit)) {
    return
  }
  const visibleTargets = getVisibleWorktreeShortcutTargets()
  const target = visibleTargets[index]
  if (target) {
    if (target.open) {
      target.open()
      return
    }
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
  const store = useAppStore.getState()
  // Why: main already consumed the key, so drop it while Cmd+J or any modal covers the tabs.
  if (store.activeModal === 'worktree-palette' || isModalBackdropShown()) {
    return
  }
  if (selectStartPageShown(store)) {
    if (selectGroupIdBehindStartPage(store) !== null && activateTabNumberShortcut(index)) {
      store.leaveStartPage()
    }
    return
  }
  activateTabNumberShortcut(index)
}

export function jumpToBotIndexFromShortcut(index: number): void {
  const store = useAppStore.getState()
  // Why: main already consumed the key, so drop it while Cmd+J or any modal covers the bots.
  if (store.activeModal === 'worktree-palette' || isModalBackdropShown()) {
    return
  }
  void activateBotNumberShortcut(index).catch((error: unknown) => {
    console.error('Failed to open the bot:', error)
  })
}

export function navigateWorktreeHistoryFromShortcut(direction: 'back' | 'forward'): void {
  const store = useAppStore.getState()
  // Why: mirror the title-bar arrows and in-renderer shortcut availability across all platforms.
  if (
    selectPendingCreationShown(store) ||
    !canNavigateWorktreeHistory(store) ||
    isModalBackdropShown()
  ) {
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
  unsubs.push(
    window.api.ui.onOpenNewWorkspace((startInChat) => {
      openNewWorkspaceFromShortcut(useAppStore.getState(), startInChat)
    })
  )
  if (window.api.ui.onOpenWorkspaceBoard) {
    unsubs.push(window.api.ui.onOpenWorkspaceBoard(openWorkspaceBoardFromShortcut))
  }
  if (window.api.ui.onToggleAgentDashboard) {
    unsubs.push(window.api.ui.onToggleAgentDashboard(toggleAgentDashboardFromWindowShortcut))
  }
  unsubs.push(window.api.ui.onOpenTasks(openTasksFromShortcut))
  unsubs.push(window.api.ui.onJumpToWorktreeIndex(jumpToWorktreeIndexFromShortcut))
  unsubs.push(window.api.ui.onJumpToTabIndex(jumpToTabIndexFromShortcut))
  unsubs.push(window.api.ui.onJumpToBotIndex(jumpToBotIndexFromShortcut))
  unsubs.push(window.api.ui.onWorktreeHistoryNavigate(navigateWorktreeHistoryFromShortcut))

  unsubs.push(window.api.ui.onMoveActiveTabToNewWindow(moveActiveTabToNewWindow))

  unsubs.push(
    window.api.ui.onToggleStatusBar(() => {
      const store = useAppStore.getState()
      store.setStatusBarVisible(!store.statusBarVisible)
    })
  )
}
