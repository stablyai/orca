import * as rightSidebarVisibility from '@/store/slices/right-sidebar/right-sidebar-visibility'
import { runBuiltInOrReplacement } from '@/lib/plugins/commands/plugin-command-replacements'
import { isFloatingWorkspacePanelFocused } from '@/store/workspaces/floating/floating-workspace-terminal-actions'
import { hasVisibleOverlay } from '@/lib/overlay-interaction/visible-overlay'
import { selectPendingCreationShown } from '@/lib/workspace/creation/worktree-creation-surface'
import { selectStartPageShown } from '@/store/slices/ui/start-page-state'
import { requestScrollToCurrentWorkspaceRevealAndRename } from '@/lib/workspace/navigation/scroll-to-current-workspace-status'
import { toast } from 'sonner'
import { readSidebarRevealTarget } from '@/components/sidebar/sidebar-reveal-target-state'
import { workspaceRenameUnsupportedReason } from '@/lib/app-commands/workspace-rename-target'
import { requestVirtualizedScrollAnchorRecord } from '@/lib/list-interaction/virtualized-scrolling/requestVirtualizedScrollAnchorRecord'
import { setShowSleepingWorkspacesKeepingActiveRow } from '@/components/sidebar/worktree-list/controls/sleeping-workspaces-visibility'
import { showTerminalShortcutCaptureNotification } from '@/lib/notifications/terminal-shortcut-capture-notification'
import { canNavigateWorktreeHistory } from '@/app-shell/chrome/titlebar-worktree-history-controls'
import { TOGGLE_WORKSPACE_BOARD_EVENT } from '@/components/sidebar/workspace-board/surface/useWorkspaceBoardPanel'
import {
  getRenderedLineageChipKeys,
  resolveChildWorkspacesToggleGroupKey
} from '@/components/sidebar/workspace-card/identity/child-workspaces-toggle-target'
import { requestTerminalTabRename } from '@/lib/workspace/tabs/terminal-tab-rename-request'
import { useAppStore } from '@/store/index'
import { readBots, readBotsEnabled } from '@/lib/bot-catalog'
import { findBotByWorkspace } from '@/lib/bots/workspaces/bot-workspace'
import { selectFocusedChatTab } from '@/lib/focused-chat-workers'
import { requestNativeChatComposerFocus } from '@/lib/text-input/focus/native-chat-composer-focus-intent'
import { openNextBotNeed } from '@/components/bots/items/opening/bot-item-open'
import {
  leaveRailPageForWorkspaces,
  showWorkspaceListThen
} from '@/components/app-rail/app-rail-navigation'
import { isWorkspaceBoardAvailable } from '../../../../shared/settings/workspace-board-availability'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import type { usePluginCommands } from '@/store/plugins/catalog/plugin-contribution-catalog'
import { isGitRepoKind } from '../../../../shared/repository/repo-kind'
import { openPluginsFromShortcut } from '@/components/app-rail/open-plugins-shortcut'
import { resolveActiveTabRenameTarget } from '@/lib/app-commands/active-tab-rename-target'
import { createPluginsSettingsShortcutHandler } from '@/lib/app-commands/plugin-settings-shortcut-handler'
import type { KeybindingActionId, KeybindingContext } from '../../../../shared/keybindings/types'
import { shortcutPlatform } from '@/app-shell/chrome/app-window-chrome'
import type { ShortcutDispatchInput } from '@/lib/app-commands/app-command-input'
import type { useAppShortcutActions } from '@/hooks/app-commands/use-app-shortcut-actions'

type AppStoreState = ReturnType<typeof useAppStore.getState>

type AppShortcutActions = ReturnType<typeof useAppShortcutActions>

export type AppShortcutState = {
  activeView: AppStoreState['activeView']
  activeWorktreeId: AppStoreState['activeWorktreeId']
  actions: AppShortcutActions
  /** From the keybinding snapshot: false keeps floating chords and maximize inert. */
  floatingWorkspaceShortcutsActive: boolean
  floatingTerminalOpen: boolean
  floatingVisibleTabCount: number
  keybindings: AppStoreState['keybindings']
  openFloatingWorkspaceMaximized: () => void
  pluginCommands: ReturnType<typeof usePluginCommands>
  setFloatingTerminalOpen: (open: boolean) => void
  terminalShortcutPolicy: NonNullable<AppStoreState['settings']>['terminalShortcutPolicy']
  workspaceChromeActive: boolean
}

export function createAppCommandHandlers(
  state: AppShortcutState,
  input?: ShortcutDispatchInput,
  keybindingContext: KeybindingContext = 'app',
  /** A plugin's `commands.run`: Orca's own action, never a plugin replacement (no loops). */
  builtInOnly = false
): Map<KeybindingActionId, () => boolean> {
  const {
    activeView,
    activeWorktreeId,
    actions,
    floatingWorkspaceShortcutsActive,
    floatingTerminalOpen,
    keybindings,
    openFloatingWorkspaceMaximized,
    terminalShortcutPolicy,
    workspaceChromeActive
  } = state
  const floatingWorkspaceFocused = isFloatingWorkspacePanelFocused()
  const rightSidebarRevealable = rightSidebarVisibility.canRevealRightSidebar({
    activeView,
    creationLayoutActive: selectPendingCreationShown(useAppStore.getState())
  })
  const claim = (actionId: KeybindingActionId, run: () => void): boolean => {
    input?.preventDefault()
    if (
      input &&
      keybindingContext === 'terminal' &&
      (terminalShortcutPolicy ?? 'orca-first') === 'orca-first'
    ) {
      showTerminalShortcutCaptureNotification({
        actionId,
        platform: shortcutPlatform,
        keybindings
      })
    }
    // A plugin command may replace the action; it falls back to `run`.
    if (builtInOnly) {
      run()
    } else {
      runBuiltInOrReplacement(actionId, run)
    }
    return true
  }
  const revealRightSidebarTab = (
    actionId: KeybindingActionId,
    tab: Parameters<AppShortcutActions['setRightSidebarTab']>[0]
  ): boolean =>
    rightSidebarRevealable
      ? claim(actionId, () => {
          actions.setRightSidebarTab(tab)
          actions.setRightSidebarOpen(true)
        })
      : false

  return new Map<KeybindingActionId, () => boolean>([
    [
      'botItem.nextNeedsYou',
      () => {
        const store = useAppStore.getState()
        if (
          !rightSidebarRevealable ||
          !workspaceChromeActive ||
          floatingWorkspaceFocused ||
          store.activeModal !== 'none' ||
          !readBotsEnabled() ||
          hasVisibleOverlay()
        ) {
          return false
        }
        const bot = findBotByWorkspace(
          readBots(),
          activeWorktreeId,
          store.activeWorkspaceExecutionHostId ?? undefined
        )
        return bot ? claim('botItem.nextNeedsYou', () => openNextBotNeed(bot)) : false
      }
    ],
    [
      'botItem.focusChat',
      () => {
        const store = useAppStore.getState()
        const target = input?.target ?? document.activeElement
        if (
          !(target instanceof Element) ||
          !target.closest('[data-bot-home-panel], [data-bot-item-pane]') ||
          store.activeModal !== 'none' ||
          hasVisibleOverlay()
        ) {
          return false
        }
        const chat = selectFocusedChatTab(store, activeWorktreeId)
        return chat
          ? claim('botItem.focusChat', () =>
              requestNativeChatComposerFocus(chat.id, { revealDraft: true })
            )
          : false
      }
    ],
    [
      'worktree.history.back',
      () => {
        const store = useAppStore.getState()
        if (
          selectPendingCreationShown(store) ||
          !canNavigateWorktreeHistory({ activeView, activeModal: store.activeModal })
        ) {
          return false
        }
        return claim('worktree.history.back', () => useAppStore.getState().goBackWorktree())
      }
    ],
    [
      'worktree.history.forward',
      () => {
        const store = useAppStore.getState()
        if (
          selectPendingCreationShown(store) ||
          !canNavigateWorktreeHistory({ activeView, activeModal: store.activeModal })
        ) {
          return false
        }
        return claim('worktree.history.forward', () => useAppStore.getState().goForwardWorktree())
      }
    ],
    [
      'sidebar.left.toggle',
      () =>
        claim('sidebar.left.toggle', () => {
          if (!showWorkspaceListThen(useAppStore)) {
            actions.toggleSidebar()
          }
        })
    ],
    [
      'sidebar.sleepingWorkspaces.toggle',
      () =>
        claim('sidebar.sleepingWorkspaces.toggle', () => {
          const store = useAppStore.getState()
          const nextShowSleeping = !store.showSleepingWorkspaces
          setShowSleepingWorkspacesKeepingActiveRow(nextShowSleeping)
          if (nextShowSleeping) {
            store.setSidebarOpen(true)
          }
        })
    ],
    [
      'sidebar.childWorkspaces.toggle',
      () => {
        const store = useAppStore.getState()
        // Locally controlled dialogs do not set activeModal.
        if (
          store.activeModal !== 'none' ||
          floatingWorkspaceFocused ||
          hasVisibleOverlay({ ignoreMatches: '[role="listbox"], [role="menu"]' })
        ) {
          return false
        }
        const groupKey = resolveChildWorkspacesToggleGroupKey(
          store,
          getRenderedLineageChipKeys(store, readRuntimeStatuses())
        )
        if (!groupKey) {
          return false
        }
        return claim('sidebar.childWorkspaces.toggle', () => {
          const expanding = store.collapsedGroups.has(groupKey)
          // Match chip-click scroll anchoring to avoid viewport jumps.
          requestVirtualizedScrollAnchorRecord('[data-worktree-sidebar]')
          store.toggleCollapsedGroup(groupKey)
          if (expanding) {
            store.setSidebarOpen(true)
          }
        })
      }
    ],
    [
      'floatingWorkspace.maximize',
      () => {
        if (floatingTerminalOpen || !floatingWorkspaceShortcutsActive) {
          return false
        }
        return claim('floatingWorkspace.maximize', openFloatingWorkspaceMaximized)
      }
    ],
    [
      'tab.rename',
      () => {
        if (
          !workspaceChromeActive ||
          floatingWorkspaceFocused ||
          selectStartPageShown(useAppStore.getState())
        ) {
          return false
        }
        // Resolve both terminal and structured-chat rename targets; a terminal-only gate silently ignores chat.
        const tabId = resolveActiveTabRenameTarget(activeWorktreeId, useAppStore.getState())
        if (!tabId) {
          return false
        }
        return claim('tab.rename', () => requestTerminalTabRename(tabId))
      }
    ],
    [
      'workspace.rename',
      () => {
        if (!workspaceChromeActive || floatingWorkspaceFocused || !activeWorktreeId) {
          return false
        }
        return claim('workspace.rename', () => {
          // A bot's or group's page is its home, not a worktree: say so rather than rename
          // something else or queue a Projects reveal that can never land.
          const unsupported = workspaceRenameUnsupportedReason(readSidebarRevealTarget())
          if (unsupported) {
            toast.info(unsupported)
            return
          }
          useAppStore.getState().setSidebarOpen(true)
          requestScrollToCurrentWorkspaceRevealAndRename()
        })
      }
    ],
    [
      'workspace.openBoard',
      () => {
        // A new profile has no board, so its (user-bound) chord falls through like any unbound key.
        if (
          activeView === 'settings' ||
          !isWorkspaceBoardAvailable(useAppStore.getState().settings)
        ) {
          return false
        }
        return claim('workspace.openBoard', () => {
          leaveRailPageForWorkspaces(useAppStore)
          window.dispatchEvent(new CustomEvent(TOGGLE_WORKSPACE_BOARD_EVENT))
        })
      }
    ],
    [
      'view.tasks',
      () => {
        const store = useAppStore.getState()
        if (activeView === 'settings' || !store.repos.some((repo) => isGitRepoKind(repo))) {
          return false
        }
        return claim('view.tasks', () => store.openTaskPage())
      }
    ],
    [
      'view.plugins',
      createPluginsSettingsShortcutHandler(input?.target, () =>
        claim('view.plugins', openPluginsFromShortcut)
      )
    ],
    [
      'sidebar.right.toggle',
      () =>
        rightSidebarVisibility.canShowRightSidebarForView(activeView)
          ? claim('sidebar.right.toggle', () => actions.toggleRightSidebar())
          : false
    ],
    [
      'sidebar.explorer.toggle',
      () =>
        rightSidebarRevealable
          ? claim('sidebar.explorer.toggle', () => actions.showRightSidebarFiles())
          : false
    ],
    [
      'sidebar.search.toggle',
      () =>
        rightSidebarRevealable
          ? claim('sidebar.search.toggle', () => actions.showRightSidebarSearch())
          : false
    ],
    [
      'sidebar.sourceControl.toggle',
      () =>
        // Why: the terminal's own find bar owns this chord while it is open.
        document.querySelector('[data-terminal-search-root]')
          ? false
          : revealRightSidebarTab('sidebar.sourceControl.toggle', 'source-control')
    ],
    ['sidebar.checks.toggle', () => revealRightSidebarTab('sidebar.checks.toggle', 'checks')],
    ['sidebar.ports.toggle', () => revealRightSidebarTab('sidebar.ports.toggle', 'ports')]
  ])
}
