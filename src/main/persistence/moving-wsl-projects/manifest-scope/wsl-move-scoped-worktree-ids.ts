import type { OrcadMigrationCatalogPayload } from '../../../../shared/orcad-migration/orcad-migration-manifest'
import type { Repo } from '../../../../shared/repository/repo-types'
import { parseWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import {
  composeWorktreeId,
  getRepoIdFromWorktreeId,
  getRepoMainWorktreeId
} from '../../../../shared/worktree/id'
import { compareKeys } from '../../migrating-orcad-catalog/source/catalog/orcad-source-key-order'

/** Every worktree id in scope the store names: each repo's main worktree and any saved for it. */
export function scopedWslMoveWorktreeIds(
  repos: readonly Repo[],
  payload: OrcadMigrationCatalogPayload,
  /** Other spellings of the payload's worktrees: terminals and shell history may be under them. */
  foldedIds: readonly string[]
): string[] {
  const repoIds = new Set(repos.map((repo) => repo.id))
  const ids = new Set([
    // Shell history can be under the saved spelling alone.
    ...repos.flatMap((repo) => [
      getRepoMainWorktreeId(repo),
      composeWorktreeId(repo.id, repo.path)
    ]),
    ...foldedIds
  ])
  const dormant = payload.dormantState
  const named = [
    ...(dormant?.worktreeMeta.map((row) => row.worktreeId) ?? []),
    ...(dormant?.worktreeLineage.map((row) => row.worktreeId) ?? []),
    ...Object.keys(dormant?.workspaceSession?.tabsByWorktree ?? {}),
    ...Object.keys(dormant?.workspaceSession?.openFilesByWorktree ?? {})
  ]
  for (const key of named) {
    const workspace = parseWorkspaceKey(key)
    const worktreeId = workspace?.type === 'worktree' ? workspace.worktreeId : key
    if (workspace?.type !== 'folder' && repoIds.has(getRepoIdFromWorktreeId(worktreeId))) {
      ids.add(worktreeId)
    }
  }
  return [...ids].sort(compareKeys)
}
