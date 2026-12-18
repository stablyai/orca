import { workspaceNavigationTarget } from '@/lib/workspace/activation/workspace-navigation-target'
import {
  computeUnmountedSidebarRows,
  getPublishedVisibleWorktreeShortcutTargets,
  hasWorktreeViewportKeyboardHandler,
  type VisibleWorktreeShortcutTarget
} from '@/components/sidebar/worktree-list/listing/visible-worktrees'
import {
  resolveCycleAnchorWorktreeId,
  resolveCycledSidebarTarget,
  resolveCycledWorktreeId
} from '@/components/sidebar/worktree-list/navigation/worktree-keyboard-cycle'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { textFieldClaimsActionKey } from '@/lib/keyboard/text-field-shortcut-policy'
import { hasVisibleOverlay } from '@/lib/overlay-interaction/visible-overlay'
import {
  invalidateWorkspaceNavigation,
  pendingWorkspaceCursor,
  queueWorkspaceStep
} from '@/lib/workspace/activation/deferred-workspace-navigation'
import { focusWindowByKey } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store/index'
import type { WorktreeNavHistoryEntry } from '@/store/slices/ui/workspace-navigation-history'
import {
  getWorktreeExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { keybindingMatchesAction } from '../../../../shared/keybindings/matching'
import { textInputOwnsComposition } from '../../../../shared/keybindings/text-input-shortcut-policy'
import { getPinnedWorktreeDisplayPolicy } from '../../../../shared/sidebar-list/row-types'
import { getActiveSidebarWorkspaceId } from '../../../../shared/workspace/identity/workspace-scope'
import { composeWorktreeHostIdentity } from '../../../../shared/worktree/host-qualified-identity'

function shortcutTargetKey(target: VisibleWorktreeShortcutTarget): string {
  return target.focusWindowKey
    ? `window:${target.focusWindowKey}`
    : composeWorktreeHostIdentity(
        normalizeExecutionHostId(target.executionHostId) ?? LOCAL_EXECUTION_HOST_ID,
        target.id
      )
}

function resolveCycledPublishedShortcutTarget(args: {
  targets: readonly VisibleWorktreeShortcutTarget[]
  activeWorktreeId: string | null
  activeWorkspaceExecutionHostId: ExecutionHostId | null
  navHistory: readonly WorktreeNavHistoryEntry[]
  navHistoryIndex: number
  direction: 'up' | 'down'
}): VisibleWorktreeShortcutTarget | null {
  if (args.targets.length === 0) {
    return null
  }
  const workspaceTargets = args.targets.filter((target) => !target.focusWindowKey)
  const anchorWorktreeId = resolveCycleAnchorWorktreeId({
    activeWorktreeId: args.activeWorktreeId,
    navHistory: args.navHistory,
    navHistoryIndex: args.navHistoryIndex,
    worktreeIds: workspaceTargets.map((target) => target.id)
  })
  let activeKey: string | null = null
  if (anchorWorktreeId !== null) {
    if (anchorWorktreeId === args.activeWorktreeId && args.activeWorkspaceExecutionHostId) {
      activeKey = composeWorktreeHostIdentity(args.activeWorkspaceExecutionHostId, anchorWorktreeId)
    } else {
      const matched = workspaceTargets.find((target) => target.id === anchorWorktreeId)
      activeKey = matched ? shortcutTargetKey(matched) : null
    }
  }
  const targetKeys = args.targets.map(shortcutTargetKey)
  const nextKey = resolveCycledWorktreeId({
    worktreeIds: targetKeys,
    activeWorktreeId: activeKey,
    direction: args.direction
  })
  if (nextKey === null) {
    return null
  }
  const nextIndex = targetKeys.indexOf(nextKey)
  return nextIndex !== -1 ? (args.targets[nextIndex] ?? null) : null
}

/** W26: In windows without a mounted worktree viewport handler (bot windows or closed sidebars), prev/next workspace cycles published targets or unmounted rows. */
export function registerUnmountedWorkspaceCycleShortcutListener(): () => void {
  const controller = new AbortController()
  const open = (id: string, executionHostId?: ExecutionHostId): void => {
    const target = workspaceNavigationTarget(useAppStore.getState, id, executionHostId)
    queueWorkspaceStep(
      target,
      ({ activateAndRevealWorkspace }) => {
        activateAndRevealWorkspace(id, {
          navigationIntent: 'user-open',
          revealInSidebar: false,
          executionHostId: target.executionHostId
        })
      },
      controller.signal
    )
  }
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.defaultPrevented || textInputOwnsComposition(event)) {
      return
    }
    if (hasWorktreeViewportKeyboardHandler()) {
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
    const pending = pendingWorkspaceCursor()
    const publishedTargets = getPublishedVisibleWorktreeShortcutTargets()
    if (publishedTargets !== null) {
      const activeSidebarWorkspaceId =
        store.activeView === 'tasks' || store.activeView === 'activity'
          ? null
          : getActiveSidebarWorkspaceId(store.activeWorkspaceKey, store.activeWorktreeId)
      const target = resolveCycledPublishedShortcutTarget({
        targets: publishedTargets,
        activeWorktreeId: pending?.worktreeId ?? activeSidebarWorkspaceId,
        activeWorkspaceExecutionHostId: pending
          ? pending.executionHostId
          : store.activeWorkspaceExecutionHostId,
        navHistory: store.worktreeNavHistory,
        navHistoryIndex: store.worktreeNavHistoryIndex,
        direction: cycleDirection
      })
      if (!target) {
        return
      }
      event.preventDefault()
      if (target.focusWindowKey) {
        invalidateWorkspaceNavigation()
        void focusWindowByKey(target.focusWindowKey)
      } else {
        open(target.id, target.executionHostId)
      }
      return
    }
    const target = resolveCycledSidebarTarget({
      rows: computeUnmountedSidebarRows(),
      pinnedDisplayPolicy: getPinnedWorktreeDisplayPolicy(store.settings),
      activeWorktreeId: pending?.worktreeId ?? store.activeWorktreeId,
      activeWorkspaceExecutionHostId: pending
        ? pending.executionHostId
        : store.activeWorkspaceExecutionHostId,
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
      invalidateWorkspaceNavigation()
      void focusWindowByKey(target.windowKey)
    } else {
      const executionHostId = getWorktreeExecutionHostId(target.row.worktree, target.row.repo)
      open(target.row.worktree.id, executionHostId)
    }
  }
  addAppKeyListener('keydown', onKeyDown)
  return () => {
    controller.abort()
    removeAppKeyListener('keydown', onKeyDown)
  }
}
