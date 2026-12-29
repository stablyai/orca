import type { AppState } from '../../types'

/** The active workspace, active group, and that group's active tab: unchanged when main only adds a tab or split group. */
export function focusedTabSelectionKey(
  state: Pick<AppState, 'activeWorktreeId' | 'activeGroupIdByWorktree' | 'groupsByWorktree'>,
  worktreeId: string
): string {
  const activeGroupId = state.activeGroupIdByWorktree[worktreeId] ?? ''
  const activeTabId =
    state.groupsByWorktree[worktreeId]?.find((group) => group.id === activeGroupId)?.activeTabId ??
    ''
  return `${state.activeWorktreeId ?? ''}|${activeGroupId}|${activeTabId}`
}
