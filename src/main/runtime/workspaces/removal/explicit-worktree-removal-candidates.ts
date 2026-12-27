import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { RuntimeWorktreeRemovalTarget } from '../catalog/runtime-worktree-selection'
import type { ResolvedWorktree } from '../catalog/runtime-worktree-path-identity'
import {
  getRepoExecutionHostId,
  isRepoOnCatalogHost,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../shared/repository/repo-types'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import { composeWorktreeId, worktreeIdentityKey } from '../../../../shared/worktree/id'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import { resolveLocalProjectRuntimesForRepos } from '../../../workspaces/execution-host/local-project-runtime-resolution'
import { rowsAtSelectorRealPath } from '../catalog/selector-path-alias'
import { adoptUnicodeVariantWorktreeMeta } from '../../../workspaces/catalog/unicode-variant-worktree-meta'
import {
  projectRepoWorktreeRows,
  scanRepoWorktreeRows,
  type RepoWorktreeRowDeps
} from '../catalog/repo-worktree-row-resolution'
import { scanRowsForIdentity, scanRowsForPath } from '../catalog/scoped-worktree-row-resolution'
import type { WorktreeRemovalRepoOwner } from '../../../workspaces/removal/worktree-removal-repo-owner'

function explicitCandidateRepos(
  store: RuntimeStore,
  exact: RuntimeWorktreeRemovalTarget | null,
  scopedOwner: WorktreeRemovalRepoOwner | undefined,
  requiredHostId?: ExecutionHostId
): { repos: Repo[]; counts: Map<string, number> } {
  if (exact) {
    const repos =
      scopedOwner?.kind === 'resolved'
        ? [scopedOwner.repo]
        : scopedOwner?.kind === 'ambiguous'
          ? [...scopedOwner.owners]
          : []
    const count = scopedOwner?.kind === 'resolved' ? scopedOwner.ownerCount : repos.length
    return { repos, counts: new Map(repos.length > 0 ? [[exact.repoId, count]] : []) }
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
}): Promise<ResolvedWorktree[]> {
  const { store, exact, matchPath, scopedOwner, requiredHostId } = args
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
        const rows = projectRepoWorktreeRows(deps, repo, null, {}, count)
        if (pathKey === undefined) {
          return rows
        }
        const exactRows = rows.filter(
          (row) => normalizeRuntimePathForComparison(row.path) === pathKey
        )
        return exactRows.length > 0
          ? exactRows
          : rowsAtSelectorRealPath(
              rows,
              matchPath!,
              (row) => row.path,
              () => isRepoOnCatalogHost(repo)
            )
      }
      const scan = await scanRepoWorktreeRows(deps, repo, runtimes, count)
      let worktrees = exact
        ? scanRowsForIdentity(repo, scan.worktrees, identityKey!)
        : scanRowsForPath(repo, scan.worktrees, pathKey!)
      if (worktrees.length === 0 && !exact && matchPath !== undefined) {
        // The lexical read missed, so the selector may name a symlink alias of a scanned checkout —
        // the same fallback path: matching applies, keeping `worktree rm` able to remove what
        // `worktree show` can name. Repos on other hosts never resolve against this disk.
        worktrees = await rowsAtSelectorRealPath(
          scan.worktrees,
          matchPath,
          (row) => row.path,
          () => isRepoOnCatalogHost(repo)
        )
      }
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
      return projectRepoWorktreeRows(deps, repo, narrowedScan, metaById, count)
    })
  )
  return byRepo.flat()
}
