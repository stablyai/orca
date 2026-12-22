import { lstat, readdir, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { isPathInsideOrEqual } from '../../../../shared/file-access/cross-platform-path'

export async function safeLstat(targetPath: string) {
  try {
    return await lstat(targetPath)
  } catch {
    return null
  }
}

export async function safeReaddir(dirPath: string) {
  try {
    return await readdir(dirPath, { withFileTypes: true })
  } catch {
    return null
  }
}

export async function safeRealpath(targetPath: string): Promise<string | null> {
  try {
    return await realpath(targetPath)
  } catch {
    return null
  }
}

/** Rejects any symlinked path segment below `realRoot` so sweeps never traverse outside `userData`. */
export async function resolveContainedDirectory(
  realRoot: string,
  segments: readonly string[]
): Promise<string | null> {
  let current = realRoot
  for (const segment of segments) {
    current = join(current, segment)
    const stat = await safeLstat(current)
    if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) {
      return null
    }
  }
  const resolved = await safeRealpath(current)
  return resolved && isPathInsideOrEqual(realRoot, resolved) ? resolved : null
}

export async function measureTreeBytes(rootPath: string, signal?: AbortSignal): Promise<number> {
  if (signal?.aborted) {
    return 0
  }
  const rootStat = await safeLstat(rootPath)
  if (!rootStat || rootStat.isSymbolicLink()) {
    return 0
  }
  if (!rootStat.isDirectory()) {
    return rootStat.size
  }
  let total = 0
  const stack: string[] = [rootPath]
  while (stack.length > 0) {
    if (signal?.aborted) {
      return total
    }
    const dir = stack.pop()
    if (!dir) {
      continue
    }
    const entries = await safeReaddir(dir)
    if (!entries) {
      continue
    }
    for (const entry of entries) {
      const childPath = join(dir, entry.name)
      const stat = await safeLstat(childPath)
      if (!stat || stat.isSymbolicLink()) {
        continue
      }
      if (stat.isDirectory()) {
        stack.push(childPath)
      } else if (stat.isFile()) {
        total += stat.size
      }
    }
  }
  return total
}

/** Traverses the full candidate tree without following symlinks and fails closed on unreadable dirs. */
export async function containsGitDirectory(
  dirPath: string,
  signal?: AbortSignal
): Promise<boolean> {
  const stack: string[] = [dirPath]
  while (stack.length > 0) {
    if (signal?.aborted) {
      return true
    }
    const dir = stack.pop()
    if (!dir) {
      continue
    }
    const entries = await safeReaddir(dir)
    if (!entries) {
      return true
    }
    for (const entry of entries) {
      if (entry.name === '.git') {
        return true
      }
      if (entry.isSymbolicLink()) {
        continue
      }
      const childPath = join(dir, entry.name)
      if (entry.isDirectory()) {
        stack.push(childPath)
      } else if (!entry.isFile()) {
        const stat = await safeLstat(childPath)
        if (!stat) {
          return true
        }
        if (!stat.isSymbolicLink() && stat.isDirectory()) {
          stack.push(childPath)
        }
      }
    }
  }
  return false
}
