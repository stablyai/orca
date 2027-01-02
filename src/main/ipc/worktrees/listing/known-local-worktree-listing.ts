import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'
import { getRepoKind, isFolderRepo } from '#shared/repository/repo-kind'
import type { DetectedWorktree, DetectedWorktreeListResult } from '#shared/worktree/types'
import { composeWorktreeId } from '#shared/worktree/id'
import type { Store } from '../../../persistence/loading-store/store'
import { resolveWorktreeScanRuntime } from '../../../runtime/workspaces/catalog/runtime-worktree-scan-cache'
import { getLocalWorktreeCatalogVersion } from '../../../workspaces/catalog/local-worktree-scan-generation'
import { peekWorktreeCatalog } from '../../../workspaces/catalog/repo-worktree-catalog-owner'
import { withoutInFlightWorktreeCreates } from '../../../workspaces/creation/worktree-create-in-flight'
import { resolveLocalProjectRuntimesForRepos } from '../../../workspaces/execution-host/local-project-runtime-resolution'
import {
  projectPendingWorktreeRemovals,
  snapshotPendingWorktreeRemovals
} from '../../../workspaces/removal/worktree-removal-listing'
import { listFolderRepoWorktrees } from './folder-workspace-catalog'
import { buildDetectedCatalogWorktrees } from './ssh-worktree-fallback'
import {
  findExactRepoOwner,
  hasConflictingStoredWorktreeOwner
} from '../../../workspaces/catalog/worktree-host-ownership'

/**
 * The visible rows of these local projects as last listed, without scanning or writing anything.
 * Projects that need a scan to answer (never listed, changed since, last scan failed) are left out.
 */
export function listKnownLocalWorktrees(
  store: Store,
  repoIds: readonly string[]
): DetectedWorktreeListResult[] {
  const requested = new Set(repoIds)
  const repos = store
    .getRepos()
    .filter(
      (repo) => requested.has(repo.id) && getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID
    )
  const runtimes = resolveLocalProjectRuntimesForRepos(store, repos)
  const allMeta = store.getAllWorktreeMeta()
  const pendingRemovals = snapshotPendingWorktreeRemovals()
  const listGitRows = (repo: Repo): DetectedWorktree[] | null => {
    const { runtimeKey } = resolveWorktreeScanRuntime(store, repo, runtimes)
    const last = peekWorktreeCatalog(repo, runtimeKey)
    if (!last?.current || last.latestScanFailed || last.observation.outcome.kind !== 'rows') {
      return null
    }
    const rows = withoutInFlightWorktreeCreates(repo.id, last.observation.outcome.worktrees)
    const ids = rows.map((row) => composeWorktreeId(repo.id, row.path))
    return hasConflictingStoredWorktreeOwner(store, repo, ids)
      ? null
      : projectPendingWorktreeRemovals(
          buildDetectedCatalogWorktrees(store, repo, rows, {
            allMeta,
            persist: false,
            selectedCheckoutCanonicalPath: last.observation.selectedCheckoutCanonicalPath
          }),
          (worktree) => worktree.id,
          true,
          pendingRemovals
        )
  }
  const known: DetectedWorktreeListResult[] = []
  for (const repo of repos) {
    if (!findExactRepoOwner(store, repo.id, LOCAL_EXECUTION_HOST_ID)) {
      continue
    }
    const rows = isFolderRepo(repo)
      ? listFolderRepoWorktrees(store, repo, false)
      : listGitRows(repo)
    // A row with no saved identity gets one from the check; a made-up one would change under its tabs.
    const worktrees = rows?.filter(
      (worktree) => worktree.visible && allMeta[worktree.id]?.instanceId
    )
    if (worktrees?.length) {
      known.push({
        repoId: repo.id,
        repoKind: getRepoKind(repo),
        authoritative: false,
        source: 'git',
        catalogVersion: getLocalWorktreeCatalogVersion(repo.id),
        worktrees
      })
    }
  }
  return known
}
