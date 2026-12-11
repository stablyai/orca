import * as path from 'node:path'
import {
  isWindowsAbsolutePathLike,
  normalizeRuntimePathForComparison
} from '../../../../shared/file-access/cross-platform-path'

function normalizeWatcherRootPath(rootPath: string): string {
  let resolved = isWindowsAbsolutePathLike(rootPath)
    ? path.win32.resolve(rootPath)
    : path.resolve(rootPath)
  // Normalize drive casing so watcher events match stored renderer paths.
  if (/^[a-zA-Z]:/.test(resolved)) {
    resolved = resolved.charAt(0).toUpperCase() + resolved.slice(1)
  }
  return resolved
}

export function getLocalWatcherRoot(rootPath: string): { key: string; path: string } {
  const normalizedPath = normalizeWatcherRootPath(rootPath)
  return {
    // Case-insensitive Windows/UNC keys must match Git's alternate spellings during cleanup.
    key: normalizeRuntimePathForComparison(normalizedPath),
    path: normalizedPath
  }
}

export function normalizeWatcherEventPath(eventPath: string): string {
  let resolved = path.resolve(eventPath)
  if (/^[a-zA-Z]:/.test(resolved)) {
    resolved = resolved.charAt(0).toUpperCase() + resolved.slice(1)
  }
  return resolved
}

export { isFilesystemDriveRoot } from '../../../../shared/file-watch/filesystem-drive-root'

/**
 * Events from a watcher subscribed at `watchPath`, re-spelled under `rootPath`: a distro's drive
 * mount is watched through its drive (`C:\x`) but renderers know it as `\\wsl.localhost\<d>\mnt\c\x`.
 * Windows paths compare case-insensitively.
 */
export function rebaseWatcherEvents<T extends { path: string }>(
  events: T[],
  watchPath: string,
  rootPath: string
): T[] {
  if (watchPath === rootPath) {
    return events
  }
  const from = watchPath.replace(/[\\/]+$/, '')
  const to = rootPath.replace(/[\\/]+$/, '')
  const fromKey = from.toLowerCase()
  return events.map((event) => {
    const key = event.path.toLowerCase()
    const inside =
      key === fromKey || (key.startsWith(fromKey) && /[\\/]/.test(event.path[from.length] ?? ''))
    return inside ? { ...event, path: to + event.path.slice(from.length) } : event
  })
}
