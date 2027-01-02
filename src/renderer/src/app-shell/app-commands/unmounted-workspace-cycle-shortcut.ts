import {
  getPublishedVisibleWorktreeShortcutTargets,
  getVisibleWorktreeShortcutTargets,
  hasWorktreeViewportKeyboardHandler,
  type VisibleWorktreeShortcutTarget
} from '@/components/sidebar/worktree-list/listing/visible-worktrees'
import {
  resolveCycleAnchorWorktreeId,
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
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { keybindingMatchesAction } from '#shared/keybindings/matching'
import { textInputOwnsComposition } from '#shared/keybindings/text-input-shortcut-policy'
import { getActiveSidebarWorkspaceId } from '#shared/workspace/identity/workspace-scope'
import { composeWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'

function shortcutTargetKey(target: VisibleWorktreeShortcutTarget): string {
  if (target.entryKey) {
    return target.entryKey
  }
  return target.focusWindowKey
    ? `window:${target.focusWindowKey}`
    : composeWorktreeHostIdentity(
        normalizeExecutionHostId(target.executionHostId) ?? LOCAL_EXECUTION_HOST_ID,
        target.id
      )
}

export function resolveCycledPublishedShortcutTarget(args: {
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
  const explicitActiveTarget =
    args.activeWorktreeId !== null
      ? workspaceTargets.find(
          (target) =>
            target.isActive === true &&
            target.id === args.activeWorktreeId &&
            (!args.activeWorkspaceExecutionHostId ||
              normalizeExecutionHostId(target.executionHostId) ===
                normalizeExecutionHostId(args.activeWorkspaceExecutionHostId))
        )
      : undefined
  const anchorWorktreeId = explicitActiveTarget
    ? explicitActiveTarget.id
    : resolveCycleAnchorWorktreeId({
        activeWorktreeId: args.activeWorktreeId,
        navHistory: args.navHistory,
        navHistoryIndex: args.navHistoryIndex,
        worktreeIds: workspaceTargets.map((target) => target.id)
      })
  let activeKey: string | null = explicitActiveTarget
    ? shortcutTargetKey(explicitActiveTarget)
    : null
  if (activeKey === null && anchorWorktreeId !== null) {
    if (anchorWorktreeId === args.activeWorktreeId && args.activeWorkspaceExecutionHostId) {
      activeKey = composeWorktreeHostIdentity(args.activeWorkspaceExecutionHostId, anchorWorktreeId)
    } else {
      const matched = workspaceTargets.find((target) => target.id === anchorWorktreeId)
      activeKey = matched ? shortcutTargetKey(matched) : null
    }
  }
  const targetKeys = args.targets.map(shortcutTargetKey)
  if (activeKey !== null && !targetKeys.includes(activeKey) && anchorWorktreeId !== null) {
    const matched = workspaceTargets.find(
      (target) =>
        target.id === anchorWorktreeId &&
        (!args.activeWorkspaceExecutionHostId ||
          normalizeExecutionHostId(target.executionHostId) ===
            normalizeExecutionHostId(args.activeWorkspaceExecutionHostId))
    )
    activeKey = matched ? shortcutTargetKey(matched) : activeKey
  }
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
    const targets =
      getPublishedVisibleWorktreeShortcutTargets() ?? getVisibleWorktreeShortcutTargets()
    const activeSidebarWorkspaceId =
      store.activeView === 'tasks' || store.activeView === 'activity'
        ? null
        : getActiveSidebarWorkspaceId(store.activeWorkspaceKey, store.activeWorktreeId)
    const target = resolveCycledPublishedShortcutTarget({
      targets,
      activeWorktreeId: activeSidebarWorkspaceId,
      activeWorkspaceExecutionHostId: store.activeWorkspaceExecutionHostId,
      navHistory: store.worktreeNavHistory,
      navHistoryIndex: store.worktreeNavHistoryIndex,
      direction: cycleDirection
    })
    if (!target) {
      return
    }
    event.preventDefault()
    if (target.open) {
      target.open()
    } else if (target.focusWindowKey) {
      void focusWindowByKey(target.focusWindowKey)
    } else {
      activateAndRevealWorkspace(target.id, {
        navigationIntent: 'user-open',
        revealInSidebar: false,
        ...(target.executionHostId ? { executionHostId: target.executionHostId } : {})
      })
    }
  }
  return listenForAppShortcuts(onKeyDown)
}
