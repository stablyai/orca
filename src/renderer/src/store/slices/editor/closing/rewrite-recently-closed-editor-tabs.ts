import type { AppState } from '../../../types'
import type { ClosedEditorTabSnapshot } from '../types/open-file'

/** Rewrites the reopen records of every workspace; `rewrite` returns null to drop one. Returns `state` itself when nothing changed. */
export function rewriteRecentlyClosedEditorTabs(
  state: AppState,
  rewrite: (snapshot: ClosedEditorTabSnapshot) => ClosedEditorTabSnapshot | null
): AppState | Pick<AppState, 'recentlyClosedEditorTabsByWorktree'> {
  let changed = false
  const next: Record<string, ClosedEditorTabSnapshot[]> = {}
  for (const [worktreeId, stack] of Object.entries(state.recentlyClosedEditorTabsByWorktree)) {
    next[worktreeId] = stack.flatMap((snapshot) => {
      const replacement = rewrite(snapshot)
      changed ||= replacement !== snapshot
      return replacement ? [replacement] : []
    })
  }
  return changed ? { recentlyClosedEditorTabsByWorktree: next } : state
}
