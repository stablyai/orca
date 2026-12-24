import { normalizeRuntimePathForComparison } from '../../../shared/file-access/cross-platform-path'
import { getRepoExecutionHostId } from '../../../shared/execution-host/execution-host'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import {
  composeWorktreeId,
  getRepoIdFromWorktreeId,
  getRepoMainWorktreeId,
  isFolderWorkspaceInstanceId,
  splitWorktreeIdForFilesystem
} from '../../../shared/worktree/id'
import type { LedgerRepo, RemovedProjectTombstone } from './removed-project-ledger'

type ChatLocationView = {
  location: { executionHostId: string; workspaceId: string }
}

/** Removed project's chat workspace ids -> the re-added project's new id; only same-identity tombstones match. */
export function planOrphanedChatRekeys(
  records: Iterable<ChatLocationView>,
  atLocation: readonly RemovedProjectTombstone[],
  repo: LedgerRepo,
  identity: string | null
): [string, string][] {
  const byRepoId = new Map(
    atLocation
      .filter((tombstone) => tombstone.identity === identity)
      .map((tombstone) => [tombstone.repoId, tombstone])
  )
  if (byRepoId.size === 0) {
    return []
  }
  const hostId = getRepoExecutionHostId(repo)
  const wanted = normalizeRuntimePathForComparison(repo.path)
  const rootId = getRepoMainWorktreeId(repo)
  const seen = new Set<string>()
  const moves: [string, string][] = []
  for (const { location } of records) {
    const { workspaceId } = location
    const removed = byRepoId.get(getRepoIdFromWorktreeId(workspaceId))
    if (location.executionHostId !== hostId || removed === undefined || seen.has(workspaceId)) {
      continue
    }
    seen.add(workspaceId)
    const worktreePath = splitWorktreeIdForFilesystem(workspaceId)?.worktreePath
    if (!worktreePath) {
      continue
    }
    const removedRoot = normalizeRuntimePathForComparison(removed.path)
    if (
      normalizeRuntimePathForComparison(worktreePath) === wanted ||
      normalizeRuntimePathForComparison(worktreePath) === removedRoot
    ) {
      moves.push([workspaceId, rootId])
    } else if (!isFolderRepo(repo) && !isFolderWorkspaceInstanceId(workspaceId)) {
      moves.push([workspaceId, composeWorktreeId(repo.id, worktreePath)])
    }
  }
  return moves
}
