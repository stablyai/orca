import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { RuntimeWorktreeRemovalTarget } from '../catalog/runtime-worktree-selection'
import type { ResolvedWorktree } from '../catalog/runtime-worktree-path-identity'
import {
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../shared/repository/repo-types'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import { composeWorktreeId, worktreeIdentityKey } from '../../../../shared/worktree/id'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import { resolveLocalProjectRuntimesForRepos } from '../../../workspaces/execution-host/local-project-runtime-resolution'
import { adoptUnicodeVariantWorktreeMeta } from '../../../workspaces/catalog/unicode-variant-worktree-meta'
import {
  projectRepoWorktreeRows,
  scanRepoWorktreeRows,
  stampRepoWorktreeRows,
  type RepoWorktreeRowDeps
} from '../catalog/repo-worktree-row-resolution'
import { scanRowsForIdentity, scanRowsForPath } from '../catalog/scoped-worktree-scan-index'
import type { WorktreeRemovalRepoOwner } from '../../../workspaces/removal/worktree-removal-repo-owner'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'

function explicitCandidateRepos(
  store: RuntimeStore,
  exact: RuntimeWorktreeRemovalTarget | null,
  scopedOwner: WorktreeRemovalRepoOwner | undefined,
  requiredHostId?: ExecutionHostId
): { repos: Repo[]; counts: Map<string, number> } {
  if (exact) {
    if (scopedOwner?.kind === 'resolved') {
      return {
        repos: [scopedOwner.repo],
        counts: new Map([[exact.repoId, scopedOwner.ownerCount]])
      }
    }
    if (scopedOwner?.kind === 'ambiguous') {
      return {
        repos: [...scopedOwner.owners],
        counts: new Map([[exact.repoId, scopedOwner.owners.length]])
      }
    }
    return { repos: [], counts: new Map() }
  }
  const counts = new Map<string, number>()
  const repos = store.getRepos().filter((repo) => {
    counts.set(repo.id, (counts.get(repo.id) ?? 0) + 1)
    return requiredHostId === undefined || getRepoExecutionHostId(repo) === requiredHostId
  })
  return { repos, counts }
}

/** Narrow raw repo listings to rows matching an explicit id or path selector before projecting. */
export async function readExplicitRemovalCandidates(args: {
  store: RuntimeStore
  rowDeps: () => RepoWorktreeRowDeps
  exact: RuntimeWorktreeRemovalTarget | null
  matchPath: string | undefined
  scopedOwner: WorktreeRemovalRepoOwner | undefined
  requiredHostId?: ExecutionHostId
  stampForGuard: boolean
}): Promise<ResolvedWorktree[]> {
  const { store, exact, matchPath, scopedOwner, requiredHostId, stampForGuard } = args
  const { repos, counts } = explicitCandidateRepos(store, exact, scopedOwner, requiredHostId)
  if (repos.length === 0) {
    return []
  }
  const deps = { ...args.rowDeps(), rowMemo: undefined, claimLineagePrune: () => null }
  const runtimes = resolveLocalProjectRuntimesForRepos(store, repos)
  const identityKey = exact && worktreeIdentityKey(exact.id)
  const pathKey = matchPath === undefined ? undefined : normalizeRuntimePathForComparison(matchPath)
  // A path can sit outside its repo root. Search raw observations and project only matching rows.
  const byRepo = await Promise.all(
    repos.map(async (repo) => {
      const count = counts.get(repo.id)!
      if (isFolderRepo(repo)) {
        if (pathKey !== undefined && normalizeRuntimePathForComparison(repo.path) !== pathKey) {
          return []
        }
        return projectRepoWorktreeRows(deps, repo, null, {}, count)
      }
      const scan = await scanRepoWorktreeRows(deps, repo, runtimes, count)
      const worktrees = exact
        ? scanRowsForIdentity(repo, scan.worktrees, identityKey!)
        : scanRowsForPath(repo, scan.worktrees, pathKey!)
      if (worktrees.length === 0) {
        return []
      }
      if (scan.ok) {
        adoptUnicodeVariantWorktreeMeta(store, repo, worktrees, { oneTarget: true })
      }
      const metaById: ReturnType<RuntimeStore['getAllWorktreeMeta']> = {}
      for (const { path } of worktrees) {
        const id = composeWorktreeId(repo.id, path)
        const meta = store.getWorktreeMeta(id)
        if (meta) {
          metaById[id] = meta
        }
      }
      const narrowedScan = { ...scan, worktrees }
      if (!stampForGuard) {
        return projectRepoWorktreeRows(deps, repo, narrowedScan, metaById, count)
      }
      const ownedMeta = new Map<string, WorktreeMeta | undefined>()
      const stamped = stampRepoWorktreeRows(
        deps,
        repo,
        narrowedScan,
        metaById,
        count,
        ownedMeta,
        false
      )
      return projectRepoWorktreeRows(deps, repo, narrowedScan, metaById, count, stamped, ownedMeta)
    })
  )
  return byRepo.flat()
}
