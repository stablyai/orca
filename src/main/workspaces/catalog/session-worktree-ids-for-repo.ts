import type { Store } from '../../persistence/loading-store/store'
import { composeWorktreeId } from '../../../shared/worktree/id'

/** Ids the saved session holds tabs under, which can exist without a metadata row. */
export function sessionWorktreeIdsForRepo(
  store: { getWorkspaceSession?: Store['getWorkspaceSession'] },
  repoId: string
): string[] {
  const session = store.getWorkspaceSession?.()
  const prefix = composeWorktreeId(repoId, '')
  const ids = new Set<string>()
  for (const record of [
    session?.tabsByWorktree,
    session?.unifiedTabs,
    session?.tabGroups,
    session?.openFilesByWorktree,
    session?.browserTabsByWorktree
  ]) {
    for (const id of Object.keys(record ?? {})) {
      if (id.startsWith(prefix)) {
        ids.add(id)
      }
    }
  }
  return [...ids]
}
