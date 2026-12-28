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
import { localWorktreePathPresence } from '../catalog/local-worktree-path-presence'
import { readWorktreeRecordPlaces } from './worktree-record-places'
import { wasWorkspaceRemovedInOrca } from './workspaces-removed-in-orca'

type Presence = typeof localWorktreePathPresence

/** Git for Windows and WSL Git can't read each other's records there, so an absent row proves nothing. */
export function unlistedWorktreesNeedProof(repo: Repo): boolean {
  return (
    process.platform === 'win32' &&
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
  presenceOf: Presence = localWorktreePathPresence
): Promise<string[]> {
  if (unlistedIds.length === 0 || !unlistedWorktreesNeedProof(repo)) {
    return []
  }
  let records: ReturnType<typeof readWorktreeRecordPlaces> | undefined
  const recorded = async (path: string): Promise<boolean> => {
    records ??= readWorktreeRecordPlaces(repo.folderUpgradeGitRootPath ?? repo.path)
    return (await records)?.mayName(path) ?? true
  }
  const kept = await Promise.all(
    unlistedIds.map(async (id) => {
      const parsed = splitWorktreeId(id)
      if (parsed?.repoId !== repo.id || wasWorkspaceRemovedInOrca(LOCAL_EXECUTION_HOST_ID, id)) {
        return false
      }
      const path = parsed.worktreePath
      if (isWslBackedPath(path)) {
        // Looking at a distro folder could start the distro; a mapped drive's record names another path.
        return parseWslUncPath(path) === null || recorded(path)
      }
      return (await folderProof(id, path, presenceOf)) ?? recorded(path)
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
  presenceOf: Presence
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
  // Without its parent folder the whole drive may be away.
  const parent = await presenceOf(dirname(path))
  return parent === 'unknown' ? uncheckable() : parent === 'directory' ? false : null
}
