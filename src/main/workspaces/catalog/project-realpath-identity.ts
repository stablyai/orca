import { realpath } from 'node:fs/promises'
import { normalizeRuntimePathForComparison } from '../../../shared/file-access/cross-platform-path'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'

async function realpathOrNull(path: string): Promise<string | null> {
  try {
    return await realpath(path)
  } catch {
    return null
  }
}

function wslDistroKey(path: string): string | null {
  // WSL resolves distro names case-insensitively, and so does every UNC path to one.
  return parseWslUncPath(path)?.distro.toLowerCase() ?? null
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
      // Why: touching a WSL UNC path boots its distro. A path inside another distro (or a
      // Windows target) can never share a real path with this target, so compare it lexically
      // instead of waking a distro the user never asked to start.
      if (projectDistro !== null && projectDistro !== targetDistro) {
        return normalizeRuntimePathForComparison(project.path)
      }
      const real = await realpathOrNull(project.path)
      return real === null ? null : normalizeRuntimePathForComparison(real)
    })
  )
  const index = keys.indexOf(target)
  return index === -1 ? null : projects[index]
}
