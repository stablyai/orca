import type { Store } from '../../persistence/loading-store/store'
import { WORKTREE_ID_SEPARATOR } from '../../../shared/terminal/pty/lifecycle/pty-session-id-format'

type SessionStore = { getWorkspaceSession?: Store['getWorkspaceSession'] }

function indexSessionIds(store: SessionStore): Map<string, Set<string>> {
  const session = store.getWorkspaceSession?.()
  const byRepo = new Map<string, Set<string>>()
  for (const record of [
    session?.tabsByWorktree,
    session?.unifiedTabs,
    session?.tabGroups,
    session?.openFilesByWorktree,
    session?.browserTabsByWorktree
  ]) {
    for (const id of Object.keys(record ?? {})) {
      // Match every repoId + separator prefix, including repo ids containing the separator.
      let end = id.indexOf(WORKTREE_ID_SEPARATOR)
      while (end !== -1) {
        const repoId = id.slice(0, end)
        let ids = byRepo.get(repoId)
        if (!ids) {
          ids = new Set()
          byRepo.set(repoId, ids)
        }
        ids.add(id)
        end = id.indexOf(WORKTREE_ID_SEPARATOR, end + 1)
      }
    }
  }
  return byRepo
}

/** One lazy snapshot per startup phase. Re-read overlapping prefixes after a move. */
export function createSessionWorktreeLookup(
  store: SessionStore
): (repoId: string, moves?: number) => string[] {
  let index: Map<string, Set<string>> | undefined
  const seen = new Set<string>()
  let snapshotMoves = 0
  return (repoId, moves = 0) => {
    const prefix = (repoId + WORKTREE_ID_SEPARATOR).split(WORKTREE_ID_SEPARATOR, 1)[0]
    if (!index || (moves !== snapshotMoves && seen.has(prefix))) {
      index = indexSessionIds(store)
      snapshotMoves = moves
      seen.clear()
    }
    seen.add(prefix)
    return [...(index.get(repoId) ?? [])]
  }
}
