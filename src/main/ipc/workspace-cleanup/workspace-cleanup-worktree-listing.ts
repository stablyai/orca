import {
  listWorktreeGraph,
  listWorktreesStrict
} from '../../git/worktrees/catalog/worktree-listing'
import { preserveFolderUpgradeWorktreePathAsync } from '../../workspaces/catalog/folder-upgrade-worktree-path'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { createFolderWorktree } from '../../workspaces/catalog/repo-worktrees'
import type { Repo } from '../../../shared/repository/repo-types'
import {
  getRepoHostIdentity,
  type HostScopedRepoKey
} from '../../../shared/repository/repo-host-identity'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import { composeWorktreeId } from '../../../shared/worktree/id'
import type { GitWorktreeInfo, Worktree } from '../../../shared/worktree/types'
import { readWorktreeMetaForHost } from '../../persistence/host-qualified-worktree-meta'
import { canonicalWorktreePath } from '../../git/worktrees/catalog/worktree-path-comparison'
import { mergeWorktree } from '../worktrees/metadata/worktree-metadata-merge'
import { isWorktreeMetaOwnedByRepo } from '../../workspaces/catalog/worktree-metadata-ownership'
import { synthesizeDisconnectedSshCleanupCandidates } from './workspace-cleanup-disconnected-ssh'
import { listWorkspaceCleanupFolderWorkspaces } from './workspace-cleanup-folder-workspaces'
import { createCompanionCheckoutFilter } from './workspace-cleanup-companion-checkouts'
import { shouldScanBroadWorkspaceCleanupWorktree } from './workspace-cleanup-scan-eligibility'
import type {
  WorkspaceCleanupCatalogCheck,
  WorkspaceCleanupScanRepoProgress
} from './workspace-cleanup-progress-emitter'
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
import { assertWslUncPathRunning, wslDistroForPath } from '../../wsl/filesystem/wsl-unc-access-gate'
import { assertUnreadWslMoveScanAllowed } from '../../persistence/moving-wsl-projects/quiescence/wsl-move-unread-drive'
import { isWslDistroNotRunningRefusal } from '../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import { resolveWorktreeScanRuntime } from '../../runtime/workspaces/catalog/runtime-worktree-scan-cache'
import { readDesktopWorktreeCatalog } from '../worktrees/listing/detected-worktree-scan-cache'
import { peekWorktreeCatalog } from '../../workspaces/catalog/repo-worktree-catalog-owner'
import type { WorktreeCatalogObservation } from '../../workspaces/catalog/repo-worktree-catalog-observation'

const verifiedForPass = new WeakMap<WorktreeCatalogObservation, string>()

export async function listCleanupGitWorktrees(
  store: RuntimeStore,
  repo: Repo,
  repoIsFolder: boolean,
  signal?: AbortSignal,
  catalogCheck: WorkspaceCleanupCatalogCheck = 'verify'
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
  await assertUnreadWslMoveScanAllowed(repo)
  const localGitOptions = getLocalProjectWorktreeGitOptions(store, repo)
  // Scans run unasked (hourly, and on opening review): a stopped distro is refused, not listed empty (E9).
  await assertWslUncPathRunning(repo.path, localGitOptions.wslDistro)
  return {
    route,
    localGitOptions,
    gitWorktrees: await withWorkspaceCleanupTimeout(
      async (signal) => {
        const options = { ...localGitOptions, signal }
        if (catalogCheck !== 'fresh') {
          const rows = await readSharedLocalCatalog(store, repo, localGitOptions, catalogCheck)
          if (rows) {
            return rows
          }
        }
        // Never join a raw listing started before this lock check.
        const list = catalogCheck === 'fresh' ? listWorktreesStrict : listWorktreeGraph
        const rows = await list(repo.path, options)
        return preserveFolderUpgradeWorktreePathAsync(repo, rows)
      },
      WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS,
      'Timed out listing worktrees.',
      signal
    )
  }
}

/** Cleanup lists every repo hourly: the sidebar's owner proves unchanged repos with an admin probe, and its scans warm the sidebar. */
async function readSharedLocalCatalog(
  store: RuntimeStore,
  repo: Repo,
  gitOptions: { wslDistro?: string },
  catalogCheck: WorkspaceCleanupCatalogCheck
): Promise<GitWorktreeInfo[] | null> {
  // A WSL listing must not boot a stopped distro (E9); keep the existing listing there.
  if (
    getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID ||
    wslDistroForPath(repo.path, gitOptions.wslDistro)
  ) {
    return null
  }
  const runtimeKey = resolveWorktreeScanRuntime(store, repo).runtimeKey
  const passId = typeof catalogCheck === 'object' ? catalogCheck.passId : undefined
  const known = passId && peekWorktreeCatalog(repo, runtimeKey)
  const samePass =
    known &&
    known.current &&
    !known.latestScanFailed &&
    verifiedForPass.get(known.observation) === passId
  const { observation, superseded } = await readDesktopWorktreeCatalog(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as in the runtime catalog reader, the hygiene plan reads only settings, worktree meta and roots.
    store as unknown as Store,
    repo,
    runtimeKey,
    gitOptions,
    false,
    catalogCheck !== 'reuse' && !samePass
  )
  if (!observation || superseded || observation.outcome.kind === 'failed') {
    return null
  }
  if (passId && !samePass) {
    verifiedForPass.set(observation, passId)
  }
  return observation.outcome.kind === 'rows' ? observation.outcome.worktrees : []
}

type CleanupGitWorktrees = Awaited<ReturnType<typeof listCleanupGitWorktrees>>

export type WorkspaceCleanupListing = {
  listRepo: (repo: Repo) => Promise<CleanupGitWorktrees>
  /** Keyed by `canonicalWorktreePath`; rejects when the repo could not be listed. */
  checkoutsByPath: (repo: Repo) => Promise<ReadonlyMap<string, GitWorktreeInfo>>
  /** A companion lives and dies with its workspace, so only a gone workspace's leftovers count alone. */
  withoutCompanionCheckouts: ReturnType<typeof createCompanionCheckoutFilter>
}

/** Lists each repo at most once per scan, for its own rows and for its companions elsewhere. */
export function createWorkspaceCleanupListing(
  store: RuntimeStore,
  signal?: AbortSignal,
  catalogCheckFor?: (repoId: string) => WorkspaceCleanupCatalogCheck
): WorkspaceCleanupListing {
  const listings = new Map<HostScopedRepoKey, Promise<CleanupGitWorktrees>>()
  const indexes = new Map<HostScopedRepoKey, Promise<ReadonlyMap<string, GitWorktreeInfo>>>()
  const listRepo = (repo: Repo): Promise<CleanupGitWorktrees> => {
    const key = getRepoHostIdentity(repo)
    let listing = listings.get(key)
    if (!listing) {
      const catalogCheck = catalogCheckFor?.(repo.id)
      listing = listCleanupGitWorktrees(store, repo, isFolderRepo(repo), signal, catalogCheck)
      listings.set(key, listing)
    }
    return listing
  }
  const indexCheckouts = async (repo: Repo) => {
    const { gitWorktrees } = await listRepo(repo)
    // Git always lists a repo's main checkout; this listing reports a failed read as empty.
    if (gitWorktrees.length === 0) {
      throw new Error(`Could not list the checkouts of ${repo.path}`)
    }
    return new Map(gitWorktrees.map((row) => [canonicalWorktreePath(row.path), row]))
  }
  const checkoutsByPath = (repo: Repo): Promise<ReadonlyMap<string, GitWorktreeInfo>> => {
    const key = getRepoHostIdentity(repo)
    const index = indexes.get(key) ?? indexCheckouts(repo)
    indexes.set(key, index)
    return index
  }
  return {
    listRepo,
    checkoutsByPath,
    withoutCompanionCheckouts: createCompanionCheckoutFilter(store, checkoutsByPath)
  }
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
  } else if (!isWslDistroNotRunningRefusal(error)) {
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
    listing: WorkspaceCleanupListing
  } & WorkspaceCleanupScanRepoProgress
): Promise<DiscoveredLocalCleanupRepo | { result: WorkspaceCleanupScanResult }> {
  const { store, repo, repoOwnerCount, scannedAt, targetWorktreeIds, includeAllWorkspaces } = args
  const repoIsFolder = isFolderRepo(repo)
  let discovered: CleanupGitWorktrees
  try {
    discovered = await args.listing.listRepo(repo)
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
    : await args.listing.withoutCompanionCheckouts(
        mergedWorktrees.filter((worktree) =>
          shouldScanBroadWorkspaceCleanupWorktree({
            includeAllWorkspaces,
            repoIsFolder,
            worktree,
            scannedAt
          })
        )
      )
  return { repo, route, mergedWorktrees, candidateWorktrees, localGitOptions, targetWorktreeIds }
}
