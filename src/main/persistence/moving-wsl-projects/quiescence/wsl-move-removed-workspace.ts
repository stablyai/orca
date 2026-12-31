/**
 * Proof that a saved workspace Sleep could not find is gone, so a move has nothing of it to pause.
 * Its caller has already ruled out a chat; a failed, partial or unreadable check proves nothing.
 */
import { isAbsolute } from 'node:path'
import type { Repo } from '#shared/repository/repo-types'
import { isFolderRepo } from '#shared/repository/repo-kind'
import { mapWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import { parseWslUncPath } from '#shared/file-access/wsl-paths'
import { isShareOutsideWslDistro } from '#shared/wsl-move/wsl-mapped-drive-paths'
import { parseGitdirMarkerPayload } from '#shared/git/metadata/gitdir-marker-payload'
import {
  composeWorktreeId,
  FOLDER_WORKSPACE_INSTANCE_SEPARATOR,
  getRepoIdFromWorktreeId,
  getRepoMainWorktreeId,
  splitWorktreeId,
  worktreeIdsEqual
} from '#shared/worktree/id'
import {
  areWorktreePathsEqual,
  resolveRevParsePath
} from '../../../git/worktrees/catalog/worktree-path-comparison'
import { isLocalRuntimeWorktreePathMissing } from '../../../runtime/workspaces/catalog/runtime-worktree-filesystem'
import { isRemovedFolderWorkspaceInstance } from '../../../workspaces/catalog/folder-workspace-meta-presence'
import type { ProjectRuntimeResolutionStore } from '../../../workspaces/execution-host/local-project-runtime-resolution'
import { getLocalProjectWorktreeGitOptions } from '../../../workspaces/execution-host/project-runtime-git-options'
import { withoutInFlightWorktreeCreates } from '../../../workspaces/creation/worktree-create-in-flight'
import { getLocalWorktreePathAccess } from '../../../workspaces/removal/local-worktree-filesystem'
import { getPathOps } from '../../../workspaces/removal/worktree-removal-home-guard'
import type { WslMoveMissingWorkspaceReason } from '#shared/wsl-move/wsl-move-pause-reason'
import type { WslDistroRunningState } from '../../../wsl/discovery/wsl-background-distro-gate'
import { wslMappedDriveDistroForPath } from '../../../wsl/filesystem/wsl-mapped-drive-last-known'
import { isDirectoryStat } from '../../../workspaces/removal/worktree-orphan-gitdir-proof'
import { readCheckoutMarkerState } from '../../../workspaces/removal/worktree-removal-gitdir-identity'
import { RepoListing } from './wsl-move-repo-listing'

// Why: each check can spawn wsl.exe, and stale rows pile up over time.
const REMOVED_WORKSPACE_CHECK_CONCURRENCY = 4

type PathAccess = ReturnType<typeof getLocalWorktreePathAccess>

export type WslMoveRemovedWorkspaceFacts = {
  store: ProjectRuntimeResolutionStore &
    Parameters<typeof isRemovedFolderWorkspaceInstance>[0] & { getRepos: () => Repo[] }
  /** Re-reads the running terminals; false when they could not all be listed. */
  refreshTerminals: () => Promise<boolean>
  hasLiveTerminal: (worktreeId: string) => boolean
  /** Whether an exit check that refuses a live or unlistable terminal still follows this pause. */
  exitCheckFollows: boolean
  /** Read afresh; never starts the distro. */
  distroRunningState: (distro: string) => Promise<WslDistroRunningState>
}

type Verdict = 'removed' | WslMoveMissingWorkspaceReason

/** Whether each of `worktreeIds` is gone, or why that is unproven; `pausedIds` are the workspaces the same pause already paused. */
export async function wslMoveRemovedWorkspaces(
  worktreeIds: readonly string[],
  facts: WslMoveRemovedWorkspaceFacts,
  pausedIds: readonly string[]
): Promise<ReadonlyMap<string, Verdict>> {
  if (worktreeIds.length === 0) {
    return new Map()
  }
  const terminalsListed = await facts.refreshTerminals().catch(() => false)
  if (!terminalsListed && !facts.exitCheckFollows) {
    return new Map(worktreeIds.map((id) => [id, 'terminals_unlisted']))
  }
  // One Git listing per repo, shared by its stale rows; read only when a leftover folder needs it.
  const listings = new Map<string, RepoListing>()
  const verdicts = await mapWithConcurrency(
    worktreeIds,
    REMOVED_WORKSPACE_CHECK_CONCURRENCY,
    async (id): Promise<[string, Verdict]> => [
      id,
      facts.hasLiveTerminal(id)
        ? 'terminal_running'
        : await judgeWorkspace(facts, id, listings, pausedIds, terminalsListed).catch(
            (): Verdict => 'folder_unreadable'
          )
    ]
  )
  return new Map(verdicts)
}

async function judgeWorkspace(
  { store, hasLiveTerminal, exitCheckFollows, distroRunningState }: WslMoveRemovedWorkspaceFacts,
  worktreeId: string,
  listings: Map<string, RepoListing>,
  pausedIds: readonly string[],
  terminalsListed: boolean
): Promise<Verdict> {
  const parsed = splitWorktreeId(worktreeId)
  const repo = store
    .getRepos()
    .find(
      (candidate) =>
        candidate.id === parsed?.repoId &&
        getRepoExecutionHostId(candidate) === LOCAL_EXECUTION_HOST_ID
    )
  if (!parsed || !repo) {
    return 'unknown_id'
  }
  if (isFolderRepo(repo)) {
    const gone =
      isRemovedFolderWorkspaceInstance(store, worktreeId, LOCAL_EXECUTION_HOST_ID) ||
      isFormerGitWorktree(repo, worktreeId)
    return !gone ? 'still_saved' : terminalsListed ? 'removed' : 'terminals_unlisted'
  }
  const { worktreePath } = parsed
  // Being created: its folder may not be there yet.
  if (withoutInFlightWorktreeCreates(repo.id, [{ path: worktreePath }]).length === 0) {
    return 'listed_by_git'
  }
  const gitOptions = getLocalProjectWorktreeGitOptions(store, repo)
  const outside = outsideRepoDistro(worktreePath, repo.path, gitOptions.wslDistro)
  if (outside) {
    // A look could start that distro or hang on the share, and a move's plan refused one Git lists.
    if (!terminalsListed || exitCheckFollows || outside.distro === null) {
      return terminalsListed ? 'removed' : 'terminals_unlisted'
    }
    const state = await distroRunningState(outside.distro)
    if (state !== 'running') {
      return state === 'stopped' ? 'removed' : 'folder_unreadable'
    }
  }
  if (!isAbsolute(worktreePath)) {
    return 'unknown_id'
  }
  if (await isLocalRuntimeWorktreePathMissing(worktreePath, gitOptions)) {
    return 'removed'
  }
  // Only a missing folder is skipped on the later exit check alone.
  if (!terminalsListed) {
    return 'terminals_unlisted'
  }
  const access = getLocalWorktreePathAccess(gitOptions, worktreePath)
  let listing = listings.get(repo.id)
  if (!listing) {
    // Not `access`: this row's folder may be in another distro, and later rows share the listing.
    const repoAccess = getLocalWorktreePathAccess(gitOptions, repo.path)
    listing = new RepoListing(repo.path, gitOptions, repoAccess)
    listings.set(repo.id, listing)
  }
  const paths = await listing.paths().catch(() => null)
  if (!paths) {
    return 'listing_failed'
  }
  if (paths.some((path) => areWorktreePathsEqual(path, worktreePath))) {
    return 'listed_by_git'
  }
  return judgeUnlistedFolder(
    worktreeId,
    worktreePath,
    gitOptions,
    listing,
    access,
    (listedId) =>
      // It can have been opened again since an earlier attempt paused it.
      !hasLiveTerminal(listedId) &&
      pausedIds.some((pausedId) => worktreeIdsEqual(pausedId, listedId))
  ).catch(() => 'marker_unreadable')
}

async function judgeUnlistedFolder(
  worktreeId: string,
  worktreePath: string,
  gitOptions: { wslDistro?: string },
  listing: RepoListing,
  access: PathAccess,
  isPaused: (listedId: string) => boolean
): Promise<Verdict> {
  const marker = await readCheckoutMarkerState(worktreePath, gitOptions)
  if (marker.kind === 'absent') {
    return 'removed'
  }
  if (marker.kind === 'file' && (await listingMayOmit(worktreePath, access))) {
    return (await holdsListedBareStore(worktreePath, access, listing))
      ? 'removed'
      : 'marker_unreadable'
  }
  // A project saved through a link is listed, and paused, under its real path.
  const listedPath = await listing.pathOf(await access.realPath(worktreePath))
  if (listedPath === null) {
    // The folder may now hold an independent clone, or a marker Git could not read.
    return marker.kind === 'file' ||
      isDirectoryStat(await access.statPath(getPathOps(worktreePath).join(worktreePath, '.git')))
      ? 'removed'
      : 'marker_unreadable'
  }
  const listedId = composeWorktreeId(getRepoIdFromWorktreeId(worktreeId), listedPath)
  return isPaused(listedId) ? 'removed' : 'listed_by_git'
}

/** Saved while the project was a Git one: its workspaces now come from saved state alone. */
function isFormerGitWorktree(repo: Repo, worktreeId: string): boolean {
  return (
    !worktreeId.includes(FOLDER_WORKSPACE_INSTANCE_SEPARATOR) &&
    !worktreeIdsEqual(worktreeId, getRepoMainWorktreeId(repo))
  )
}

/** The folder around a bare store is no checkout, and Git lists the store in its place. */
async function holdsListedBareStore(
  worktreePath: string,
  access: PathAccess,
  listing: RepoListing
): Promise<boolean> {
  const gitFile = getPathOps(worktreePath).join(worktreePath, '.git')
  const gitdir = parseGitdirMarkerPayload(String(await access.readPath(gitFile)))
  if (!gitdir) {
    return false
  }
  const store = await listing.pathOf(
    await access.realPath(resolveRevParsePath(worktreePath, gitdir))
  )
  return store !== null && (await listing.isBare(store))
}

/** The other distro (null: another share) the folder is in, by its path and last-known drives. */
function outsideRepoDistro(
  worktreePath: string,
  repoPath: string,
  runtimeDistro: string | undefined
): { distro: string | null } | null {
  const distro =
    parseWslUncPath(repoPath)?.distro ?? wslMappedDriveDistroForPath(repoPath) ?? runtimeDistro
  if (!distro) {
    return null
  }
  const own = parseWslUncPath(worktreePath)?.distro ?? wslMappedDriveDistroForPath(worktreePath)
  if (own !== null) {
    return own.toLowerCase() === distro.toLowerCase() ? null : { distro: own }
  }
  return isShareOutsideWslDistro(worktreePath, distro) ? { distro: null } : null
}

/** Git leaves out a worktree whose record it can't read, so a record without its folder proves nothing. */
async function listingMayOmit(worktreePath: string, access: PathAccess): Promise<boolean> {
  const gitFile = getPathOps(worktreePath).join(worktreePath, '.git')
  const gitdir = parseGitdirMarkerPayload(String(await access.readPath(gitFile)))
  if (!gitdir) {
    return true
  }
  const record = resolveRevParsePath(worktreePath, gitdir)
  try {
    return !String(await access.readPath(getPathOps(record).join(record, 'gitdir'))).trim()
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      throw error
    }
  }
  try {
    await access.statPath(record)
    return true
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      throw error
    }
    return false
  }
}
