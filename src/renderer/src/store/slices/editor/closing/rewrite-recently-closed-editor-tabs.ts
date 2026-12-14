import type { AppState } from '../../../types'
import type { ClosedEditorTabSnapshot } from '../types/open-file'

/** Rewrites the reopen records of every workspace; `rewrite` returns null to drop one. Returns `state` itself when nothing changed. */
export function rewriteRecentlyClosedEditorTabs(
  state: AppState,
  rewrite: (snapshot: ClosedEditorTabSnapshot) => ClosedEditorTabSnapshot | null
):
  | AppState
  | Pick<AppState, 'recentlyClosedEditorTabsByWorktree' | 'recentlyClosedTabKindsByWorktree'> {
  let changed = false
  const next: Record<string, ClosedEditorTabSnapshot[]> = {}
  let kindsByWorktree = state.recentlyClosedTabKindsByWorktree
  for (const [worktreeId, stack] of Object.entries(state.recentlyClosedEditorTabsByWorktree)) {
    const dropped = new Set<number>()
    next[worktreeId] = stack.flatMap((snapshot, index) => {
      const replacement = rewrite(snapshot)
      changed ||= replacement !== snapshot
      if (!replacement) {
        dropped.add(index)
        return []
      }
      return [replacement]
    })
    if (dropped.size > 0) {
      // Both lists are newest first, so the nth editor marker stands for the nth record.
      let editorIndex = 0
      kindsByWorktree = {
        ...kindsByWorktree,
        [worktreeId]: (kindsByWorktree[worktreeId] ?? []).filter(
          (kind) => kind !== 'editor' || !dropped.has(editorIndex++)
        )
      }
    }
  }
  return changed
    ? {
        recentlyClosedEditorTabsByWorktree: next,
        recentlyClosedTabKindsByWorktree: kindsByWorktree
      }
    : state
}
