import type {
  WorkspaceListItem,
  Worktree,
  WorktreeRowView
} from '../../worktree/workspace-list/workspace-list-types'

/** When a workspace last changed, from the freshest stamp the host sent. */
export function workspaceActivityAt(row: Worktree): number | null {
  const at = row.lastActivityAt ?? row.lastOutputAt ?? row.createdAt
  return typeof at === 'number' && at > 0 ? at : null
}

/** Untouched this long, a workspace folds under its project's "N more". */
export const INACTIVE_AFTER_MS = 48 * 60 * 60 * 1000

/** Not open on the desktop, nothing running, nothing unread, not pinned, and quiet for two days. Bots never fold. */
export function isInactiveWorkspace(row: Worktree, view: WorktreeRowView, now: number): boolean {
  if (
    view.botFacts ||
    view.botWorkspace ||
    view.botChatLine ||
    view.botGroupFacts ||
    row.botHome === true ||
    row.botOwner
  ) {
    return false
  }
  if (
    row.isActive ||
    row.isPinned ||
    row.unread ||
    row.liveTerminalCount > 0 ||
    (row.agents?.length ?? 0) > 0
  ) {
    return false
  }
  const at = workspaceActivityAt(row)
  return at !== null && now - at > INACTIVE_AFTER_MS
}

/** Splits a section's rows by subtree: a parent folds with its children, and only when every one of them is inactive. */
export function splitInactiveWorkspaces(
  items: readonly WorkspaceListItem[],
  now: number,
  held?: (item: WorkspaceListItem) => boolean
): { shown: WorkspaceListItem[]; folded: WorkspaceListItem[] } {
  const shown: WorkspaceListItem[] = []
  const folded: WorkspaceListItem[] = []
  let start = 0
  while (start < items.length) {
    let end = start + 1
    while (end < items.length && (items[end]!.view.lineageDepth ?? 0) > 0) {
      end += 1
    }
    const tree = items.slice(start, end)
    const inactive = tree.every(
      (item) => !held?.(item) && isInactiveWorkspace(item.row, item.view, now)
    )
    ;(inactive ? folded : shown).push(...tree)
    start = end
  }
  // A project never folds away everything: its most recent workspace stays in view.
  if (shown.length === 0 && folded.length > 0) {
    let first = 1
    while (first < folded.length && (folded[first]!.view.lineageDepth ?? 0) > 0) {
      first += 1
    }
    shown.push(...folded.splice(0, first))
  }
  return { shown, folded }
}

/** The last row under its parent, whose lineage line fades out. */
export function isLastLineageChild(items: readonly WorkspaceListItem[], index: number): boolean {
  const depth = items[index]?.view.lineageDepth ?? 0
  const next = items[index + 1]?.view.lineageDepth ?? 0
  return depth > 0 && next < depth
}
