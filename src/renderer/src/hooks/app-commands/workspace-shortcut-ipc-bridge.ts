import { TOGGLE_QUICK_COMMANDS_MENU_EVENT } from '@/lib/terminal/quick-commands/quick-commands-menu-events'
import { TOGGLE_WORKSPACE_BOARD_EVENT } from '@/components/sidebar/workspace-board/surface/useWorkspaceBoardPanel'
import { activateTabNumberShortcut } from '@/lib/keyboard/tab-number-shortcuts'
import { emitCmdJRowIndexJump } from '@/lib/workspace/search/palette/cmd-j-row-index-jump'
import { getVisibleWorktreeShortcutTargets } from '@/components/sidebar/worktree-list/listing/visible-worktrees'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { isGitRepoKind } from '../../../../shared/repository/repo-kind'
import { runBuiltInOrReplacement } from '@/lib/plugins/commands/plugin-command-replacements'
import { useAppStore } from '../../store/index'
import { showWorkspaceListThen } from '../../components/app-rail/app-rail-navigation'
import { isWorkspaceBoardAvailable } from '../../../../shared/settings/workspace-board-availability'
import { toggleAgentDashboardFromShortcut } from './agent-dashboard-command'
import { openNewWorkspaceFromShortcut } from './new-workspace-command'
import { selectWorktreeCreationSurfaceShown } from '@/lib/workspace/creation/worktree-creation-surface'
import { isMac } from '../../app-shell/chrome/app-window-chrome'
import { canNavigateWorktreeHistory } from '../../app-shell/chrome/titlebar-worktree-history-controls'
import { isModalBackdropShown } from '@/lib/overlay-interaction/visible-overlay'

export function registerWorkspaceShortcutIpcBridge(unsubs: (() => void)[]): void {
  unsubs.push(
    window.api.ui.onOpenQuickOpen(() => {
      const store = useAppStore.getState()
      if (store.activeView === 'terminal' && store.activeWorktreeId !== null) {
        store.openModal('quick-open')
      }
    })
  )

  unsubs.push(
    window.api.ui.onToggleQuickCommandsMenu(() => {
      window.dispatchEvent(new CustomEvent(TOGGLE_QUICK_COMMANDS_MENU_EVENT))
    })
  )

  unsubs.push(
    window.api.ui.onOpenNewWorkspace(() => {
      const store = useAppStore.getState()
      openNewWorkspaceFromShortcut(store)
    })
  )

  if (window.api.ui.onOpenWorkspaceBoard) {
    unsubs.push(
      window.api.ui.onOpenWorkspaceBoard(() => {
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
      })
    )
  }

  if (window.api.ui.onToggleAgentDashboard) {
    unsubs.push(
      window.api.ui.onToggleAgentDashboard(() => {
        toggleAgentDashboardFromShortcut(useAppStore.getState(), () => {
          void window.api.dashboard.openPopout()
        })
      })
    )
  }

  unsubs.push(
    window.api.ui.onOpenTasks(() => {
      const store = useAppStore.getState()
      if (store.activeView === 'settings' || !store.repos.some((repo) => isGitRepoKind(repo))) {
        return
      }
      runBuiltInOrReplacement('view.tasks', () => store.openTaskPage())
    })
  )

  unsubs.push(
    window.api.ui.onJumpToWorktreeIndex((index) => {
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
        activateAndRevealWorkspace(target.id, {
          navigationIntent: 'user-open',
          // Why: the digit addresses a workspace-list row, so show the list it acted on.
          showWorkspaceList: true,
          ...(target.executionHostId ? { executionHostId: target.executionHostId } : {})
        })
      }
    })
  )

  unsubs.push(
    window.api.ui.onJumpToTabIndex((index) => {
      // Why: main already consumed the key, so drop it while Cmd+J or any modal covers the tabs.
      if (useAppStore.getState().activeModal === 'worktree-palette' || isModalBackdropShown()) {
        return
      }
      activateTabNumberShortcut(index)
    })
  )

  const stepWorktreeHistory = (direction: 'back' | 'forward'): void => {
    const store = useAppStore.getState()
    if (direction === 'back') {
      runBuiltInOrReplacement('worktree.history.back', () => store.goBackWorktree())
    } else {
      runBuiltInOrReplacement('worktree.history.forward', () => store.goForwardWorktree())
    }
  }

  unsubs.push(
    window.api.ui.onWorktreeHistoryNavigate((direction) => {
      const store = useAppStore.getState()
      // Why: on macOS, mirror the title-bar arrows, in-renderer shortcut, and swipe availability; preserve non-macOS shortcut gating.
      if (
        (isMac ? selectWorktreeCreationSurfaceShown(store) : store.activeView !== 'terminal') ||
        !canNavigateWorktreeHistory(store)
      ) {
        return
      }
      stepWorktreeHistory(direction)
    })
  )

  // Why bubble phase: browser surfaces (page toolbar, streamed page) claim side buttons for their
  // own page history with preventDefault first. Presses inside a local page never reach this DOM.
  const onMouseSideButton = (event: MouseEvent): void => {
    if (event.defaultPrevented || (event.button !== 3 && event.button !== 4)) {
      return
    }
    // Why: act only where the title-bar ← → arrows show, and leave other presses to the platform.
    if (!canNavigateWorktreeHistory(useAppStore.getState())) {
      return
    }
    event.preventDefault()
    stepWorktreeHistory(event.button === 3 ? 'back' : 'forward')
  }
  window.addEventListener('mouseup', onMouseSideButton)
  unsubs.push(() => window.removeEventListener('mouseup', onMouseSideButton))

  unsubs.push(
    window.api.ui.onToggleStatusBar(() => {
      const store = useAppStore.getState()
      store.setStatusBarVisible(!store.statusBarVisible)
    })
  )
}
