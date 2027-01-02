import { realpath } from 'node:fs/promises'
import { basename, dirname, resolve } from 'node:path'
import { toWindowsWslPath } from '#shared/file-access/wsl-paths'
import { areWorktreePathsEqual } from '../../git/worktrees/catalog/worktree-path-comparison'
import { getRepoHostIdentity, type RepoHostTarget } from '#shared/repository/repo-host-identity'

type InFlightWorktreeCreate = { repoId: string; paths: string[] }

const inFlightCreates = new Set<InFlightWorktreeCreate>()
const claimedCreatePaths = new Set<string>()
const openCreatesByProject = new Map<string, number>()

export class ProjectWorktreeCreateInProgressError extends Error {
  readonly code = 'worktree_create_in_progress'
  constructor() {
    super('A workspace is still being created in this project. Try again when it finishes.')
    this.name = 'ProjectWorktreeCreateInProgressError'
  }
}

/** Call in the same tick the create reads its project row, so removal sees every create that could land a workspace. */
export async function withProjectWorktreeCreate<T>(
  repo: RepoHostTarget,
  create: () => Promise<T>
): Promise<T> {
  const key = getRepoHostIdentity(repo)
  openCreatesByProject.set(key, (openCreatesByProject.get(key) ?? 0) + 1)
  try {
    return await create()
  } finally {
    const remaining = (openCreatesByProject.get(key) ?? 1) - 1
    if (remaining === 0) {
      openCreatesByProject.delete(key)
    } else {
      openCreatesByProject.set(key, remaining)
    }
  }
}

/** A create that outlives its project lands a workspace no project owns. */
export function assertNoProjectWorktreeCreate(repo: RepoHostTarget): void {
  if (openCreatesByProject.has(getRepoHostIdentity(repo))) {
    throw new ProjectWorktreeCreateInProgressError()
  }
}

export type WorktreeCreatePathClaim = {
  /** Synchronous, so the path check that calls it cannot interleave with another create's. */
  claim: (worktreePath: string) => boolean
  release: () => void
}

/** Concurrent creates can both find a path free before either adds it; the later one must take its next candidate. */
export function openWorktreeCreatePathClaim(): WorktreeCreatePathClaim {
  let held: string | null = null
  const release = (): void => {
    if (held !== null) {
      claimedCreatePaths.delete(held)
      held = null
    }
  }
  return {
    claim: (worktreePath) => {
      if (held !== null && areWorktreePathsEqual(held, worktreePath)) {
        return true
      }
      for (const claimed of claimedCreatePaths) {
        if (areWorktreePathsEqual(claimed, worktreePath)) {
          return false
        }
      }
      release()
      claimedCreatePaths.add(worktreePath)
      held = worktreePath
      return true
    },
    release
  }
}

// Git lists real paths even when creation uses a symlink and the leaf does not exist yet.
export async function resolveCreatePathAlias(worktreePath: string): Promise<string> {
  let ancestor = worktreePath
  const missing: string[] = []
  for (;;) {
    try {
      return resolve(await realpath(ancestor), ...missing)
    } catch (error) {
      if (
        typeof error !== 'object' ||
        error === null ||
        !('code' in error) ||
        error.code !== 'ENOENT'
      ) {
        return worktreePath
      }
      const parent = dirname(ancestor)
      if (parent === ancestor) {
        return worktreePath
      }
      missing.unshift(basename(ancestor))
      ancestor = parent
    }
  }
}

export async function resolveWorktreeCreateTargetPaths(
  worktreePath: string,
  options: { wslDistro?: string } = {}
): Promise<string[]> {
  const hostPath =
    process.platform === 'win32' && options.wslDistro && worktreePath.startsWith('/')
      ? toWindowsWslPath(worktreePath, options.wslDistro)
      : worktreePath
  return [worktreePath, hostPath, await resolveCreatePathAlias(hostPath)]
}

/** Hide untagged checkouts until metadata makes sidebar filters reliable. */
export async function holdInFlightWorktreeCreate(
  repoId: string,
  worktreePath: string,
  options: { wslDistro?: string } = {}
): Promise<() => void> {
  const entry: InFlightWorktreeCreate = {
    repoId,
    paths: await resolveWorktreeCreateTargetPaths(worktreePath, options)
  }
  inFlightCreates.add(entry)
  return () => {
    inFlightCreates.delete(entry)
  }
}

export function withoutInFlightWorktreeCreates<T extends { path: string }>(
  repoId: string,
  rows: T[]
): T[] {
  if (inFlightCreates.size === 0) {
    return rows
  }
  const held = [...inFlightCreates].filter((entry) => entry.repoId === repoId)
  if (held.length === 0) {
    return rows
  }
  return rows.filter(
    (row) =>
      !held.some((entry) => entry.paths.some((path) => areWorktreePathsEqual(row.path, path)))
  )
}
