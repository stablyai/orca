import { realpath } from 'node:fs/promises'
import { isRepoOnCatalogHost } from '#shared/execution-host/execution-host'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import { parseWslUncPath } from '#shared/file-access/wsl-paths'
import type { Repo } from '#shared/repository/repo-types'
import type { GitWorktreeInfo } from '#shared/worktree/types'
import { areRuntimePathsEqual } from '#shared/worktree/visibility/ownership'
import { wslMappedDriveDistroForPath } from '../../wsl/filesystem/wsl-mapped-drive-last-known-read'
import { folderUpgradeBridgeOffline } from './folder-upgrade-worktree-path'

async function realpathOrNull(path: string): Promise<string | null> {
  try {
    return await realpath(path)
  } catch {
    return null
  }
}

function wslDistroKey(path: string): string | null {
  // A drive letter mapped into a distro boots it too; its last-known mapping never opens the drive.
  const distro = parseWslUncPath(path)?.distro ?? wslMappedDriveDistroForPath(path)
  // WSL resolves distro names case-insensitively, and so does every UNC path to one.
  return distro?.toLowerCase() ?? null
}

/** Resolve symlink aliases so the same checkout cannot be registered twice. */
export async function findProjectAtSameRealPath<T extends { path: string }>(
  projects: readonly T[],
  path: string
): Promise<T | null> {
  if (projects.length === 0) {
    return null
  }
  const targetRealPath = await realpathOrNull(path)
  if (!targetRealPath) {
    return null
  }
  const target = normalizeRuntimePathForComparison(targetRealPath)
  const targetDistro = wslDistroKey(targetRealPath)
  const keys = await Promise.all(
    projects.map(async (project) => {
      const projectDistro = wslDistroKey(project.path)
      // Why: touching a WSL path (UNC or a mapped drive) boots its distro. A path inside another
      // distro (or a Windows target) can never share a real path with this target, so skip it
      // instead of waking a distro the user never asked to start. A Windows symlink or junction
      // into a stopped distro still gets resolved: spotting one would mean touching the link.
      if (projectDistro !== null && projectDistro !== targetDistro) {
        return null
      }
      const real = await realpathOrNull(project.path)
      return real === null ? null : normalizeRuntimePathForComparison(real)
    })
  )
  const index = keys.indexOf(target)
  return index === -1 ? null : projects[index]
}

/** Resolve local repo realpath only when scanned rows miss a direct path match (symlink or casing alias). */
export async function resolveSelectedCheckoutCanonicalPath(
  repo: Pick<Repo, 'path' | 'connectionId' | 'executionHostId'> & { wslBridgeOffline?: boolean },
  worktrees: readonly Pick<GitWorktreeInfo, 'path'>[]
): Promise<string | undefined> {
  if (
    worktrees.length === 0 ||
    worktrees.some((worktree) => areRuntimePathsEqual(worktree.path, repo.path))
  ) {
    return undefined
  }
  if (
    !isRepoOnCatalogHost(repo) ||
    folderUpgradeBridgeOffline(repo) ||
    wslDistroKey(repo.path) !== null
  ) {
    return undefined
  }
  const canonical = await realpathOrNull(repo.path)
  if (!canonical || areRuntimePathsEqual(canonical, repo.path)) {
    return undefined
  }
  return canonical
}
