import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import {
  listRepoWorktreeGraph,
  createFolderWorktree
} from '../../workspaces/catalog/repo-worktrees'
import type { Repo } from '../../../shared/repository/repo-types'
import type { GitWorktreeInfo, Worktree } from '../../../shared/worktree/types'
import { readWorktreeMetaForHost } from '../../persistence/host-qualified-worktree-meta'
import { isWorktreeMetaOwnedByRepo } from '../../workspaces/catalog/worktree-metadata-ownership'
import { mergeWorktree } from '../worktrees/metadata/worktree-metadata-merge'
import type {
  WorkspaceCleanupScanError,
  WorkspaceCleanupScanResult
} from '../../../shared/workspace-cleanup/workspace-cleanup'
import {
  WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS,
  createWorkspaceCleanupScanError,
  toSafeWorkspaceCleanupRepoScanError,
  withWorkspaceCleanupTimeout
} from './workspace-cleanup-scan-primitives'
import { ExecutionHostNotDispatchableError } from '../../providers/execution-host-provider-dispatch'
import {
  isRemoteWorkspaceCleanupHost,
  resolveWorkspaceCleanupRepoGitRoute,
  type WorkspaceCleanupGitRoute
} from './workspace-cleanup-git-route'
import {
  getLocalProjectWorktreeGitOptions,
  type LocalProjectWorktreeGitOptions
} from '../../workspaces/execution-host/project-runtime-git-options'
import type { Store } from '../../persistence/loading-store/store'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { wslDistroForPath } from '../../wsl/filesystem/wsl-unc-access-gate'
import { resolveWorktreeScanRuntime } from '../../runtime/workspaces/catalog/runtime-worktree-scan-cache'
import { readDesktopWorktreeCatalog } from '../worktrees/listing/detected-worktree-scan-cache'

export async function listCleanupGitWorktrees(
  store: RuntimeStore,
  repo: Repo,
  repoIsFolder: boolean,
  signal?: AbortSignal
): Promise<{
  route: WorkspaceCleanupGitRoute
  gitWorktrees: GitWorktreeInfo[]
  localGitOptions: LocalProjectWorktreeGitOptions
}> {
  const route = resolveWorkspaceCleanupRepoGitRoute(repo)
  if (repoIsFolder) {
    return { route, gitWorktrees: [createFolderWorktree(repo)], localGitOptions: {} }
  }
  if (route.kind === 'ssh') {
    return { route, gitWorktrees: [], localGitOptions: {} }
  }
  const localGitOptions = getLocalProjectWorktreeGitOptions(store, repo)
  return {
    route,
    localGitOptions,
    gitWorktrees: await withWorkspaceCleanupTimeout(
      async (signal) =>
        (await readSharedLocalCatalog(store, repo, localGitOptions)) ??
        (await listRepoWorktreeGraph(repo, { ...localGitOptions, signal })),
      WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS,
      'Timed out listing worktrees.',
      signal
    )
  }
}

/** Joins each listed checkout with the metadata this host owns for it. */
export function mergeCleanupGitWorktrees(
  store: RuntimeStore,
  repo: Repo,
  hostId: ExecutionHostId,
  repoOwnerCount: number,
  gitWorktrees: readonly GitWorktreeInfo[]
): Worktree[] {
  return gitWorktrees.map((gitWorktree) => {
    const worktreeId = `${repo.id}::${gitWorktree.path}`
    // Host-qualified first: the same repoId::path is a different checkout on each host.
    const hostMeta = readWorktreeMetaForHost(store, worktreeId, hostId)
    const meta = store.getWorktreeMeta(worktreeId)
    const ownedMeta =
      hostMeta ?? (isWorktreeMetaOwnedByRepo(repo, meta, repoOwnerCount) ? meta : undefined)
    return mergeWorktree(repo.id, gitWorktree, ownedMeta, repo.displayName)
  })
}

/** Cleanup lists every repo hourly: the sidebar's owner proves unchanged repos with an admin probe, and its scans warm the sidebar. */
async function readSharedLocalCatalog(
  store: RuntimeStore,
  repo: Repo,
  gitOptions: { wslDistro?: string }
): Promise<GitWorktreeInfo[] | null> {
  // A WSL listing must not boot a stopped distro (E9); keep the existing listing there.
  if (
    getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID ||
    wslDistroForPath(repo.path, gitOptions.wslDistro)
  ) {
    return null
  }
  const { observation, superseded } = await readDesktopWorktreeCatalog(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as in the runtime catalog reader, the hygiene plan reads only settings, worktree meta and roots.
    store as unknown as Store,
    repo,
    resolveWorktreeScanRuntime(store, repo).runtimeKey,
    gitOptions,
    false
  )
  // Superseded or failed owner reads fall back to this listing's own Git read.
  if (!observation || superseded || observation.outcome.kind === 'failed') {
    return null
  }
  return observation.outcome.kind === 'rows' ? observation.outcome.worktrees : []
}

export function handleRepoWorktreeListError(args: {
  repo: Repo
  targeted: boolean
  scannedAt: number
  error: unknown
  onErrors?: (errors: WorkspaceCleanupScanError[]) => void
}): WorkspaceCleanupScanResult {
  const { repo, targeted, scannedAt, error, onErrors } = args
  if (error instanceof ExecutionHostNotDispatchableError) {
    // Routine for a runtime host, whose cleanup belongs to that environment's own server.
    console.warn('Workspace cleanup skipped a host this process does not execute', error.hostId)
  } else {
    console.error('Workspace cleanup repo scan failed', error)
  }
  if (isRemoteWorkspaceCleanupHost(repo) && !targeted) {
    // Broad scans silently omit remote hosts that become unreachable mid-scan.
    return { scannedAt, candidates: [], errors: [] }
  }
  const errors = [createWorkspaceCleanupScanError(repo, toSafeWorkspaceCleanupRepoScanError(error))]
  onErrors?.(errors)
  return { scannedAt, candidates: [], errors }
}
