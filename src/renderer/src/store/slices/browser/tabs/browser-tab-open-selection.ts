import { resolveWebSessionVisibleTabId } from '@/runtime/web-session-tabs-sync/navigation/web-session-focus-intent'
import type { AppState } from '../../../types'

type OpenSelection = {
  activeWorktreeId: string | null
  executionHostId: string | null
  groupId: string | null
  visibleTabId: string | null
}

export function captureBrowserOpenSelection(state: AppState, worktreeId: string): OpenSelection {
  return {
    activeWorktreeId: state.activeWorktreeId,
    executionHostId: state.activeWorkspaceExecutionHostId ?? null,
    groupId: state.activeGroupIdByWorktree[worktreeId] ?? null,
    visibleTabId: resolveWebSessionVisibleTabId(state, worktreeId)
  }
}

// Navigation only if the earlier pick existed, still exists and is no longer picked: a host snapshot filling or replacing an unknown state is not the user.
export function browserOpenSelectionMoved(
  before: OpenSelection,
  state: AppState,
  worktreeId: string
): boolean {
  const now = captureBrowserOpenSelection(state, worktreeId)
  const groups = state.groupsByWorktree[worktreeId] ?? []
  const tabs = state.unifiedTabsByWorktree[worktreeId] ?? []
  return (
    now.activeWorktreeId !== before.activeWorktreeId ||
    (before.executionHostId !== null &&
      now.executionHostId !== null &&
      now.executionHostId !== before.executionHostId) ||
    (before.groupId !== null &&
      groups.some((group) => group.id === before.groupId) &&
      now.groupId !== before.groupId) ||
    (before.visibleTabId !== null &&
      tabs.some((tab) => tab.id === before.visibleTabId) &&
      now.visibleTabId !== before.visibleTabId)
  )
}
