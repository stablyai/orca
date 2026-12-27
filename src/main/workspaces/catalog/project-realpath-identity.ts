import { realpath } from 'node:fs/promises'
import { normalizeRuntimePathForComparison } from '../../../shared/file-access/cross-platform-path'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import { wslMappedDriveDistroForPath } from '../../wsl/filesystem/wsl-mapped-drive-last-known-read'

async function realpathOrNull(path: string): Promise<string | null> {
  try {
    return await realpath(path)
  } catch {
    return null
  }
}

/** The distro a WSL UNC or mapped-drive path lives in (case-insensitive), or null off WSL. */
export function wslDistroKey(path: string): string | null {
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
