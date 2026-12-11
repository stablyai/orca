import {
  computeUnmountedSidebarRows,
  getPublishedVisibleWorktreeShortcutTargets
} from '@/components/sidebar/worktree-list/listing/visible-worktrees'
import { resolveCycledSidebarTarget } from '@/components/sidebar/worktree-list/navigation/worktree-keyboard-cycle'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { textFieldClaimsActionKey } from '@/lib/keyboard/text-field-shortcut-policy'
import { hasVisibleOverlay } from '@/lib/overlay-interaction/visible-overlay'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { focusWindowByKey } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store/index'
import { getWorktreeExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { keybindingMatchesAction } from '../../../../shared/keybindings/matching'
import { textInputOwnsComposition } from '../../../../shared/keybindings/text-input-shortcut-policy'
import { getPinnedWorktreeDisplayPolicy } from '../../../../shared/sidebar-list/row-types'

/** W26: In windows without a mounted sidebar (e.g. workspace windows), prev/next workspace cycles main's order. */
export function registerUnmountedWorkspaceCycleShortcutListener(): () => void {
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.defaultPrevented || textInputOwnsComposition(event)) {
      return
    }
    if (getPublishedVisibleWorktreeShortcutTargets() !== null) {
      return
    }
    const store = useAppStore.getState()
    if (store.activeModal !== 'none') {
      return
    }
    const platform = getShortcutPlatform()
    const keybindings = store.settings?.keybindings
    const cycleDirection = keybindingMatchesAction(
      'worktree.navigateUp',
      event,
      platform,
      keybindings
    )
      ? 'up'
      : keybindingMatchesAction('worktree.navigateDown', event, platform, keybindings)
        ? 'down'
        : null
    if (!cycleDirection) {
      return
    }
    const cycleAction = cycleDirection === 'up' ? 'worktree.navigateUp' : 'worktree.navigateDown'
    if (textFieldClaimsActionKey(event, cycleAction) || hasVisibleOverlay()) {
      return
    }
    const target = resolveCycledSidebarTarget({
      rows: computeUnmountedSidebarRows(),
      pinnedDisplayPolicy: getPinnedWorktreeDisplayPolicy(store.settings),
      activeWorktreeId: store.activeWorktreeId,
      activeWorkspaceExecutionHostId: store.activeWorkspaceExecutionHostId,
      lastActiveWorkspace: null,
      navHistory: store.worktreeNavHistory,
      navHistoryIndex: store.worktreeNavHistoryIndex,
      direction: cycleDirection
    })
    if (!target) {
      return
    }
    event.preventDefault()
    if (target.kind === 'project-window') {
      void focusWindowByKey(target.windowKey)
    } else {
      const executionHostId = getWorktreeExecutionHostId(target.row.worktree, target.row.repo)
      activateAndRevealWorkspace(target.row.worktree.id, {
        navigationIntent: 'user-open',
        revealInSidebar: false,
        executionHostId
      })
    }
  }
  addAppKeyListener('keydown', onKeyDown)
  return () => removeAppKeyListener('keydown', onKeyDown)
}
