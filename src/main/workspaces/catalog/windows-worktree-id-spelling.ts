import type { Repo } from '../../../shared/repository/repo-types'
import type { GitWorktreeInfo } from '../../../shared/worktree/types'
import { composeWorktreeId } from '../../../shared/worktree/id'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../shared/execution-host/execution-host'

const WINDOWS_DRIVE_PATH = /^[A-Za-z]:[\\/]/

/** Windows git lists `C:/…`, WSL git translated to `C:\…`; both name one checkout. Case and separators only, no short-name expansion. */
function windowsDrivePathKey(path: string): string | null {
  return WINDOWS_DRIVE_PATH.test(path)
    ? path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
    : null
}

/**
 * Keep the id a checkout's metadata already uses when the listing spells its Windows drive path
 * differently, so switching a project between Windows and WSL git never re-keys a worktree.
 * New checkouts, and paths with no single stored spelling, keep the listed spelling.
 */
export function preferStoredWindowsWorktreeSpelling(
  repo: Pick<Repo, 'id' | 'connectionId' | 'executionHostId'>,
  worktrees: GitWorktreeInfo[],
  /** Read only when a listed path is a Windows drive path. */
  storedWorktreeIds: () => Iterable<string>
): GitWorktreeInfo[] {
  if (
    getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID ||
    !worktrees.some(({ path }) => WINDOWS_DRIVE_PATH.test(path))
  ) {
    return worktrees
  }
  const prefix = composeWorktreeId(repo.id, '')
  const stored = new Set<string>()
  // Drive-path key -> the one stored spelling; null when several spellings are stored.
  const storedByKey = new Map<string, string | null>()
  for (const id of storedWorktreeIds()) {
    if (!id.startsWith(prefix)) {
      continue
    }
    const path = id.slice(prefix.length)
    stored.add(path)
    const key = windowsDrivePathKey(path)
    if (key !== null) {
      storedByKey.set(key, storedByKey.has(key) ? null : path)
    }
  }
  if (storedByKey.size === 0) {
    return worktrees
  }
  // Two listed spellings of one path are collapsed later; never fold them here.
  const listedKeys = new Map<string, number>()
  for (const { path } of worktrees) {
    const key = windowsDrivePathKey(path)
    if (key !== null) {
      listedKeys.set(key, (listedKeys.get(key) ?? 0) + 1)
    }
  }
  let changed = false
  const next = worktrees.map((worktree) => {
    const key = windowsDrivePathKey(worktree.path)
    if (key === null || stored.has(worktree.path) || listedKeys.get(key) !== 1) {
      return worktree
    }
    const storedPath = storedByKey.get(key)
    if (!storedPath) {
      return worktree
    }
    changed = true
    return { ...worktree, path: storedPath }
  })
  return changed ? next : worktrees
}
