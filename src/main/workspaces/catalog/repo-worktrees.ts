import { preserveFolderUpgradeWorktreePath } from './folder-upgrade-worktree-path'
import type { Repo } from '../../../shared/repository/repo-types'
import type { GitWorktreeInfo } from '../../../shared/worktree/types'
import {
  listVisibleWorktreeGraphSharedStrict,
  listWorktreeGraph,
  listWorktrees
} from '../../git/worktrees/catalog/worktree-scan-cache'
import { peekWorktreeCatalog } from './repo-worktree-catalog-owner'
import {
  resolveWorktreeScanCacheTtlMs,
  resolveWorktreeScanRuntime
} from '../../runtime/workspaces/catalog/runtime-worktree-scan-cache'
import type { Store } from '../../persistence/loading-store/store'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../shared/execution-host/execution-host'
import { resolveGitRouteForHost } from '../../providers/execution-host-provider-dispatch'
import { areWorktreePathsEqual } from '../../git/worktrees/catalog/worktree-path-comparison'
import { WorktreeCatalogUnavailableError } from '../../../shared/worktree/catalog/worktree-catalog-availability'
import { isWslMoveRepoHostOwned } from '../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { listRegisteredWorktreeCatalog } from './worktree-catalog-scan-availability'

type LocalRepoWorktreeListOptions = {
  wslDistro?: string
  signal?: AbortSignal
}

function hasLocalRepoWorktreeListOptions(options: LocalRepoWorktreeListOptions | undefined) {
  return options?.wslDistro !== undefined || options?.signal !== undefined
}

export function isRepoRoot(repos: Repo[], resolvedTarget: string): boolean {
  return repos.some(
    (repo) =>
      getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID &&
      areWorktreePathsEqual(repo.path, resolvedTarget)
  )
}

export function createFolderWorktree(repo: Repo): GitWorktreeInfo {
  return {
    path: repo.path,
    head: '',
    branch: '',
    isBare: false,
    // Folder workspaces use the folder itself as their sole primary worktree.
    isMainWorktree: true
  }
}

export async function listRepoWorktrees(
  repo: Repo,
  options?: LocalRepoWorktreeListOptions
): Promise<GitWorktreeInfo[]> {
  return listRoutedRepoWorktrees(repo, options, listWorktrees)
}

// A failed scan must reject: an authoritative empty list would prune live worktrees.
export async function listRepoWorktreesForDetectedScan(
  repo: Repo,
  options?: LocalRepoWorktreeListOptions,
  fresh = false
): Promise<GitWorktreeInfo[]> {
  return listRoutedRepoWorktrees(repo, options, (path, opts) =>
    listRegisteredWorktreeCatalog(path, opts, fresh)
  )
}

function assertLocalGitRoute(repo: Repo): void {
  const route = resolveGitRouteForHost(getRepoExecutionHostId(repo))
  if (route.kind === 'runtime') {
    // Nested runtime SSH targets belong to the server's namespace.
    throw new WorktreeCatalogUnavailableError(
      `Worktree catalog unavailable for ${repo.path}: host ${route.hostId} is not reachable from this process.`
    )
  }
  if (route.kind === 'ssh') {
    // An unreachable host is not an empty catalog; callers would prune live worktrees.
    throw new WorktreeCatalogUnavailableError(
      `Worktree catalog unavailable for ${repo.path}: SSH connection "${route.connectionId}" is not connected.`
    )
  }
}

// The kept local row of a moved project: its WSL host runs its Git, so reading here only loads wsl.exe.
function assertNotWslHostOwned(repo: Repo): void {
  if (isWslMoveRepoHostOwned(repo)) {
    throw new WorktreeCatalogUnavailableError(
      `Worktree catalog unavailable for ${repo.path}: the project moved to its WSL host.`
    )
  }
}

async function listRoutedRepoWorktrees(
  repo: Repo,
  options: LocalRepoWorktreeListOptions | undefined,
  listLocal: (
    repoPath: string,
    options?: LocalRepoWorktreeListOptions
  ) => Promise<GitWorktreeInfo[]>
): Promise<GitWorktreeInfo[]> {
  if (isFolderRepo(repo)) {
    return [createFolderWorktree(repo)]
  }
  assertLocalGitRoute(repo)
  assertNotWslHostOwned(repo)
  const worktrees = hasLocalRepoWorktreeListOptions(options)
    ? await listLocal(repo.path, options)
    : await listLocal(repo.path)
  return preserveFolderUpgradeWorktreePath(repo, worktrees)
}

/**
 * Path-only callers skip the expensive per-worktree sparse-checkout probe. `strict`: a failed Git
 * scan rejects instead of reading as no worktrees, for callers that must not treat it as absence.
 */
export async function listRepoWorktreeGraph(
  repo: Repo,
  options?: LocalRepoWorktreeListOptions,
  { strict = false }: { strict?: boolean } = {}
): Promise<GitWorktreeInfo[]> {
  return listRoutedRepoWorktrees(
    repo,
    options,
    strict ? listVisibleWorktreeGraphSharedStrict : listWorktreeGraph
  )
}

/** Fast-path membership check against a current catalog observation; false means fall back to a live scan. */
export function isLocalPathInCurrentWorktreeCatalog(
  store: Store,
  repo: Repo,
  matchesPath: (worktreePath: string) => boolean
): boolean {
  const peeked = peekWorktreeCatalog(repo, resolveWorktreeScanRuntime(store, repo).runtimeKey)
  return Boolean(
    peeked?.current &&
    // Worktrees removed outside Orca never invalidate the catalog, so old rows cannot prove ownership.
    Date.now() - peeked.observation.completedAt <= resolveWorktreeScanCacheTtlMs(repo) &&
    peeked.observation.outcome.kind === 'rows' &&
    peeked.observation.outcome.worktrees.some((worktree) => matchesPath(worktree.path))
  )
}

/** Strict local graph scan skipping per-worktree sparse-checkout probes for path-only callers. */
export async function listLocalRepoWorktreeGraphStrict(
  repo: Repo,
  options?: LocalRepoWorktreeListOptions
): Promise<GitWorktreeInfo[]> {
  if (getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID) {
    throw new Error('Cannot list worktrees for a remote repository')
  }
  if (isFolderRepo(repo)) {
    return [createFolderWorktree(repo)]
  }
  const worktrees = hasLocalRepoWorktreeListOptions(options)
    ? await listVisibleWorktreeGraphSharedStrict(repo.path, options)
    : await listVisibleWorktreeGraphSharedStrict(repo.path)
  return preserveFolderUpgradeWorktreePath(repo, worktrees)
}
