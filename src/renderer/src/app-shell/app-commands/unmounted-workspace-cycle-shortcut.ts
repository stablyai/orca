import { listHiddenByRailPage } from '@/components/app-rail/app-rail-navigation'
import {
  computeUnmountedSidebarRows,
  getPublishedVisibleWorktreeShortcutTargets,
  hasWorktreeViewportKeyboardHandler,
  stepWorktreeViewport,
  type VisibleWorktreeShortcutTarget
} from '@/components/sidebar/worktree-list/listing/visible-worktrees'
import {
  resolveCycleAnchorWorktreeId,
  resolveCycledSidebarTarget,
  resolveCycledWorktreeId
} from '@/components/sidebar/worktree-list/navigation/worktree-keyboard-cycle'
import { listenForAppShortcuts } from '@/hooks/app-commands/keyboard-double-tap-reader'
import type { KeybindingInput } from '#shared/keybindings/types'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { textFieldClaimsActionKey } from '@/lib/keyboard/text-field-shortcut-policy'
import { hasVisibleOverlay } from '@/lib/overlay-interaction/visible-overlay'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { focusWindowByKey } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store/index'
import type { WorktreeNavHistoryEntry } from '@/store/slices/ui/workspace-navigation-history'
import {
  getWorktreeExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { keybindingMatchesAction } from '#shared/keybindings/matching'
import { textInputOwnsComposition } from '#shared/keybindings/text-input-shortcut-policy'
import { getPinnedWorktreeDisplayPolicy } from '#shared/sidebar-list/row-types'
import { getActiveSidebarWorkspaceId } from '#shared/workspace/identity/workspace-scope'
import { composeWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'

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

/** False when there is no workspace to move to. */
function cycleUnmountedWorkspace(direction: 'up' | 'down'): boolean {
  const store = useAppStore.getState()
  const publishedTargets = getPublishedVisibleWorktreeShortcutTargets()
  if (publishedTargets !== null) {
    const activeSidebarWorkspaceId =
      store.activeView === 'tasks' || store.activeView === 'activity'
        ? null
        : getActiveSidebarWorkspaceId(store.activeWorkspaceKey, store.activeWorktreeId)
    const target = resolveCycledPublishedShortcutTarget({
      targets: publishedTargets,
      activeWorktreeId: activeSidebarWorkspaceId,
      activeWorkspaceExecutionHostId: store.activeWorkspaceExecutionHostId,
      navHistory: store.worktreeNavHistory,
      navHistoryIndex: store.worktreeNavHistoryIndex,
      direction
    })
    if (!target) {
      return false
    }
    if (target.focusWindowKey) {
      void focusWindowByKey(target.focusWindowKey)
    } else {
      activateAndRevealWorkspace(target.id, {
        navigationIntent: 'user-open',
        revealInSidebar: false,
        ...(target.executionHostId ? { executionHostId: target.executionHostId } : {})
      })
    }
    return true
  }
  const target = resolveCycledSidebarTarget({
    rows: computeUnmountedSidebarRows(),
    pinnedDisplayPolicy: getPinnedWorktreeDisplayPolicy(store.settings),
    activeWorktreeId: store.activeWorktreeId,
    activeWorkspaceExecutionHostId: store.activeWorkspaceExecutionHostId,
    lastActiveWorkspace: null,
    navHistory: store.worktreeNavHistory,
    navHistoryIndex: store.worktreeNavHistoryIndex,
    direction
  })
  if (!target) {
    return false
  }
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
  return true
}

/** Moves to the previous or next workspace in sidebar order, as the keyboard shortcut does. */
export function stepWorkspace(direction: 'up' | 'down', isRepeat: boolean): void {
  // A rail page hides the list, so its rows are not what the person is looking at.
  if (!listHiddenByRailPage() && !stepWorktreeViewport(direction, isRepeat)) {
    cycleUnmountedWorkspace(direction)
  }
}

/** In windows without a mounted worktree viewport handler (bot windows or closed sidebars), prev/next workspace cycles published targets or unmounted rows. */
export function registerUnmountedWorkspaceCycleShortcutListener(): () => void {
  const onKeyDown = (event: KeyboardEvent, input: KeybindingInput): void => {
    if (
      event.defaultPrevented ||
      textInputOwnsComposition(event) ||
      (event.target instanceof Element && event.target.closest('[data-shortcut-recorder-active]'))
    ) {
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
    const keybindings = store.keybindings
    const cycleDirection = keybindingMatchesAction(
      'worktree.navigateUp',
      input,
      platform,
      keybindings
    )
      ? 'up'
      : keybindingMatchesAction('worktree.navigateDown', input, platform, keybindings)
        ? 'down'
        : null
    if (!cycleDirection) {
      return
    }
    const cycleAction = cycleDirection === 'up' ? 'worktree.navigateUp' : 'worktree.navigateDown'
    if (textFieldClaimsActionKey(event, cycleAction) || hasVisibleOverlay()) {
      return
    }
    if (cycleUnmountedWorkspace(cycleDirection)) {
      event.preventDefault()
    }
  }
  return listenForAppShortcuts(onKeyDown)
}
