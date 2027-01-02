import { dirname, join } from 'node:path'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import { parseWslUncPath } from '#shared/file-access/wsl-paths'
import { isFolderRepo } from '#shared/repository/repo-kind'
import type { Repo } from '#shared/repository/repo-types'
import { splitWorktreeId } from '#shared/worktree/id'
import { isWslBackedPath } from '../../wsl/filesystem/wsl-mapped-drive-last-known'
import {
  localWorktreeDirectoryEmptiness,
  localWorktreePathPresence
} from '../catalog/local-worktree-path-presence'
import { readWorktreeRecordPlaces, worktreeRecordPlaceKey } from './worktree-record-places'
import {
  noteRepoAwaitingActivityAnswer,
  workspaceActivityVerdict
} from './active-workspace-liveness'
import { wasWorkspaceRemovedInOrca } from './workspaces-removed-in-orca'

type Presence = typeof localWorktreePathPresence
type ParentEmptiness = typeof localWorktreeDirectoryEmptiness

/** Git reports worktrees on an unmounted drive, or written by the other Git on Windows, like deleted ones. */
export function unlistedWorktreesNeedProof(repo: Repo): boolean {
  return (
    getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID &&
    !isFolderRepo(repo) &&
    // A repo inside a distro is always read by that distro's Git.
    !isWslBackedPath(repo.path)
  )
}

/** Which of these unlisted worktrees are not proven removed, so nothing saved for them may go. */
export async function worktreesNotProvenRemoved(
  repo: Repo,
  unlistedIds: readonly string[],
  presenceOf: Presence = localWorktreePathPresence,
  parentEmptinessOf: ParentEmptiness = localWorktreeDirectoryEmptiness,
  prunablePaths?: readonly string[]
): Promise<string[]> {
  if (unlistedIds.length === 0 || !unlistedWorktreesNeedProof(repo)) {
    return []
  }
  let registered: ReadonlySet<string> | undefined
  const listedAsPrunable = (path: string): boolean => {
    if (process.platform === 'win32' || !prunablePaths?.length) {
      return false
    }
    registered ??= new Set(prunablePaths.map(worktreeRecordPlaceKey))
    return registered.has(worktreeRecordPlaceKey(path))
  }
  let records: ReturnType<typeof readWorktreeRecordPlaces> | undefined
  const recorded = async (path: string): Promise<boolean> => {
    if (listedAsPrunable(path)) {
      return true
    }
    records ??= readWorktreeRecordPlaces(repo.folderUpgradeGitRootPath ?? repo.path)
    return (await records)?.mayName(path) ?? true
  }
  const parentChecks = new Map<string, ReturnType<ParentEmptiness>>()
  const parentEmptiness = (dir: string): ReturnType<ParentEmptiness> => {
    let check = parentChecks.get(dir)
    if (!check) {
      check = parentEmptinessOf(dir)
      parentChecks.set(dir, check)
    }
    return check
  }
  const kept = await Promise.all(
    unlistedIds.map(async (id) => {
      const parsed = splitWorktreeId(id)
      if (parsed?.repoId !== repo.id || wasWorkspaceRemovedInOrca(LOCAL_EXECUTION_HOST_ID, id)) {
        return false
      }
      const activity = workspaceActivityVerdict(id)
      if (activity === 'yes') {
        return true
      }
      if (activity === 'unknown') {
        noteRepoAwaitingActivityAnswer(repo.id)
        return true
      }
      const path = parsed.worktreePath
      if (isWslBackedPath(path)) {
        // Looking at a distro folder could start the distro; a mapped drive's record names another path.
        return parseWslUncPath(path) === null || recorded(path)
      }
      return (await folderProof(id, path, presenceOf, parentEmptiness)) ?? recorded(path)
    })
  )
  return unlistedIds.filter((_, index) => kept[index])
}

// A hanging drive costs each check its full timeout, and listings wait for it.
const HANGING_CHECK_REUSE_MS = 30_000
// Quicker failures, such as a folder Windows is still deleting, are checked again at once.
const HANGING_CHECK_MS = 500
const hangingUntilById = new Map<string, number>()

/** True: still a checkout, or can't tell. False: deleted. Null: the folder alone doesn't say. */
async function folderProof(
  id: string,
  path: string,
  presenceOf: Presence,
  parentEmptinessOf: ParentEmptiness
): Promise<boolean | null> {
  if (Date.now() < (hangingUntilById.get(id) ?? 0)) {
    return true
  }
  hangingUntilById.delete(id)
  const startedAt = Date.now()
  const uncheckable = (): true => {
    if (Date.now() - startedAt >= HANGING_CHECK_MS) {
      hangingUntilById.set(id, Date.now() + HANGING_CHECK_REUSE_MS)
    }
    return true
  }
  const marker = await presenceOf(join(path, '.git'))
  if (marker !== 'missing') {
    return marker === 'unknown' ? uncheckable() : true
  }
  const folder = await presenceOf(path)
  if (folder === 'unknown') {
    return uncheckable()
  }
  if (folder !== 'missing') {
    return null
  }
  // A missing or empty parent folder looks like an unmounted drive; only a non-empty parent proves deletion.
  const parent = await parentEmptinessOf(dirname(path))
  return parent === 'unknown' ? uncheckable() : parent === 'nonempty' ? false : null
}
