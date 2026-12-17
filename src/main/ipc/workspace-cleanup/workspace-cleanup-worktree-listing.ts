import { isLiveWorktreeCatalogRoute } from '../../workspaces/catalog/repo-worktree-catalog-route'
import {
  getLocalWorktreeScanGeneration,
  isLocalWorktreeScanGenerationCurrent
} from '../../workspaces/catalog/local-worktree-scan-generation'
import { peekListingDuringMainPathCheck } from '../../workspaces/catalog/repo-worktree-catalog-owner'
import { preserveRegisteredMainWorktreePath } from '../../workspaces/catalog/registered-main-worktree-path'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import {
  listRepoWorktreeGraph,
  createFolderWorktree
} from '../../workspaces/catalog/repo-worktrees'
import type { Repo } from '../../../shared/repository/repo-types'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import { composeWorktreeId } from '../../../shared/worktree/id'
import type { GitWorktreeInfo, Worktree } from '../../../shared/worktree/types'
import { readWorktreeMetaForHost } from '../../persistence/host-qualified-worktree-meta'
import { mergeWorktree } from '../worktrees/metadata/worktree-metadata-merge'
import { isWorktreeMetaOwnedByRepo } from '../../workspaces/catalog/worktree-metadata-ownership'
import { synthesizeDisconnectedSshCleanupCandidates } from './workspace-cleanup-disconnected-ssh'
import { listWorkspaceCleanupFolderWorkspaces } from './workspace-cleanup-folder-workspaces'
import { shouldScanBroadWorkspaceCleanupWorktree } from './workspace-cleanup-scan-eligibility'
import type { WorkspaceCleanupScanRepoProgress } from './workspace-cleanup-progress-emitter'
import type {
  WorkspaceCleanupScanError,
  WorkspaceCleanupScanResult
} from '../../../shared/workspace-cleanup/workspace-cleanup'
import {
  WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS,
  WorkspaceCleanupScanCancelledError,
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
  LOCAL_EXECUTION_HOST_ID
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
  localGitOptions?: LocalProjectWorktreeGitOptions
}> {
  const route = resolveWorkspaceCleanupRepoGitRoute(repo)
  if (repoIsFolder) {
    return { route, gitWorktrees: [createFolderWorktree(repo)] }
  }
  if (route.kind === 'ssh') {
    return { route, gitWorktrees: [] }
  }
  const localGitOptions = getLocalProjectWorktreeGitOptions(store, repo)
  // Never start a stopped WSL distro to list a cleanup candidate.
  const runtimeKey =
    getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID &&
    !wslDistroForPath(repo.path, localGitOptions.wslDistro)
      ? resolveWorktreeScanRuntime(store, repo).runtimeKey
      : undefined
  let direct: { generation: number; rows?: GitWorktreeInfo[] } | undefined
  const gitWorktrees = await withWorkspaceCleanupTimeout(
    async (readSignal) => {
      if (runtimeKey !== undefined) {
        const shared = await readSharedLocalCatalog(store, repo, runtimeKey, localGitOptions)
        if (shared) {
          return shared
        }
      }
      if (process.platform === 'darwin' && runtimeKey !== undefined) {
        direct = { generation: getLocalWorktreeScanGeneration(repo.id) }
      }
      const rows = await listRepoWorktreeGraph(repo, { ...localGitOptions, signal: readSignal })
      if (direct) {
        direct.rows = rows
      }
      return preserveRegisteredMainWorktreePath(store, repo, rows)
    },
    WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS,
    'Timed out listing worktrees.',
    signal,
    // Only a completed, still-current Git listing may stand in for a slow macOS case check.
    () => {
      if (process.platform !== 'darwin' || runtimeKey === undefined) {
        return undefined
      }
      if (!direct) {
        return peekListingDuringMainPathCheck(repo, runtimeKey)
      }
      return isLocalWorktreeScanGenerationCurrent(repo.id, direct.generation) &&
        isLiveWorktreeCatalogRoute(repo.id, LOCAL_EXECUTION_HOST_ID, {
          repoPath: repo.path,
          runtimeKey
        })
        ? direct.rows
        : undefined
    }
  )
  return { route, localGitOptions, gitWorktrees }
}

/** Hourly cleanup shares the sidebar's Git listing and its inexpensive check for unchanged repos. */
async function readSharedLocalCatalog(
  store: RuntimeStore,
  repo: Repo,
  runtimeKey: string,
  gitOptions: { wslDistro?: string }
): Promise<GitWorktreeInfo[] | null> {
  const { observation, superseded } = await readDesktopWorktreeCatalog(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as in the runtime catalog reader, the hygiene plan reads only settings, worktree meta and roots.
    store as unknown as Store,
    repo,
    runtimeKey,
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

export type DiscoveredLocalCleanupRepo = {
  repo: Repo
  route: Extract<WorkspaceCleanupGitRoute, { kind: 'local' }>
  mergedWorktrees: Worktree[]
  candidateWorktrees: Worktree[]
  localGitOptions?: LocalProjectWorktreeGitOptions
  targetWorktreeIds?: ReadonlySet<string>
}

export async function discoverWorkspaceCleanupRepo(
  args: {
    store: RuntimeStore
    repo: Repo
    repoOwnerCount: number
    scannedAt: number
    targetWorktreeIds?: ReadonlySet<string>
    includeAllWorkspaces: boolean
    signal?: AbortSignal
  } & WorkspaceCleanupScanRepoProgress
): Promise<DiscoveredLocalCleanupRepo | { result: WorkspaceCleanupScanResult }> {
  const { store, repo, repoOwnerCount, scannedAt, targetWorktreeIds, includeAllWorkspaces } = args
  const repoIsFolder = isFolderRepo(repo)
  let discovered: Awaited<ReturnType<typeof listCleanupGitWorktrees>>
  try {
    discovered = await listCleanupGitWorktrees(store, repo, repoIsFolder, args.signal)
  } catch (error) {
    if (error instanceof WorkspaceCleanupScanCancelledError) {
      throw error
    }
    return {
      result: handleRepoWorktreeListError({
        repo,
        targeted: targetWorktreeIds !== undefined,
        scannedAt,
        error,
        onErrors: args.onErrors
      })
    }
  }
  const { route, gitWorktrees, localGitOptions } = discovered
  if (route.kind === 'ssh') {
    const candidates =
      targetWorktreeIds || includeAllWorkspaces
        ? synthesizeDisconnectedSshCleanupCandidates(
            store,
            repo,
            scannedAt,
            repoOwnerCount,
            targetWorktreeIds,
            includeAllWorkspaces
          )
        : []
    args.onWorktreesDiscovered?.(candidates.length)
    candidates.forEach((c) => args.onCandidateScanned?.(c))
    return { result: { scannedAt, candidates, errors: [] } }
  }
  const mergedWorktrees =
    repoIsFolder && includeAllWorkspaces
      ? listWorkspaceCleanupFolderWorkspaces(store, repo, repoOwnerCount)
      : gitWorktrees.map((wt) => {
          const id = composeWorktreeId(repo.id, wt.path)
          const meta = store.getWorktreeMeta(id)
          const owned =
            readWorktreeMetaForHost(store, id, route.hostId) ??
            (isWorktreeMetaOwnedByRepo(repo, meta, repoOwnerCount) ? meta : undefined)
          return mergeWorktree(repo.id, wt, owned, repo.displayName)
        })
  const candidateWorktrees = targetWorktreeIds
    ? mergedWorktrees.filter((wt) => targetWorktreeIds.has(wt.id))
    : mergedWorktrees.filter((worktree) =>
        shouldScanBroadWorkspaceCleanupWorktree({
          includeAllWorkspaces,
          repoIsFolder,
          worktree,
          scannedAt
        })
      )
  return { repo, route, mergedWorktrees, candidateWorktrees, localGitOptions, targetWorktreeIds }
}
