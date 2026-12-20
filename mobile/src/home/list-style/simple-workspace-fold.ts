import type {
  WorkspaceListItem,
  Worktree
} from '../../worktree/workspace-list/workspace-list-types'

/** When a workspace last changed, from the freshest stamp the host sent. */
export function workspaceActivityAt(row: Worktree): number | null {
  const at = row.lastActivityAt ?? row.lastOutputAt ?? row.createdAt
  return typeof at === 'number' && at > 0 ? at : null
}

/** Untouched this long, a workspace folds under its project's "N more". */
export const INACTIVE_AFTER_MS = 48 * 60 * 60 * 1000

/** Nothing running, nothing unread, not pinned, and quiet for two days. */
export function isInactiveWorkspace(row: Worktree, now: number): boolean {
  if (row.isPinned || row.unread || row.liveTerminalCount > 0 || (row.agents?.length ?? 0) > 0) {
    return false
  }
  const at = workspaceActivityAt(row)
  return at !== null && now - at > INACTIVE_AFTER_MS
}

/** Splits a section's rows; a folded parent takes its children with it, a child never folds alone. */
export function splitInactiveWorkspaces(
  items: readonly WorkspaceListItem[],
  now: number
): { shown: WorkspaceListItem[]; folded: WorkspaceListItem[] } {
  const shown: WorkspaceListItem[] = []
  const folded: WorkspaceListItem[] = []
  let folding = false
  for (const item of items) {
    if ((item.view.lineageDepth ?? 0) === 0) {
      folding = isInactiveWorkspace(item.row, now)
    }
    ;(folding ? folded : shown).push(item)
  }
  return { shown, folded }
}
