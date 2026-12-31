import {
  getConnectionExecutionHostId,
  getRepoExecutionHostId,
  getRepoSshConnectionId,
  toRuntimeExecutionHostId
} from '#shared/execution-host/execution-host'
import {
  isPosixAbsolutePath,
  isWindowsAbsolutePathLike,
  normalizeRuntimePathForLocalPlatform
} from '#shared/file-access/cross-platform-path'
import type { FilesystemPathFlavor } from '#shared/file-access/filesystem-path-flavor'
import { parentHostBrowsePath } from '#shared/file-access/host-browse-paths'
import type { Repo } from '#shared/repository/repo-types'
import type { DirEntry } from './remote-file-browser-entry-actions'

const MAX_PROJECT_FOLDERS = 3

export function remoteProjectFolders(
  repos: readonly Repo[],
  runtimeEnvironmentId: string | undefined,
  targetId: string | undefined,
  resolvedPath: string,
  pathFlavor: FilesystemPathFlavor
): DirEntry[] {
  if (!runtimeEnvironmentId && !targetId) {
    return []
  }
  const host = runtimeEnvironmentId
    ? toRuntimeExecutionHostId(runtimeEnvironmentId)
    : getConnectionExecutionHostId(targetId)
  const isAbsolute = pathFlavor === 'win32' ? isWindowsAbsolutePathLike : isPosixAbsolutePath
  const keyOf = (path: string) =>
    normalizeRuntimePathForLocalPlatform(path, pathFlavor === 'win32' ? 'win32' : 'linux')
  const current = keyOf(resolvedPath)
  const folders = new Map<string, { path: string; count: number }>()
  for (const repo of repos) {
    // A server's own disk and its nested SSH targets share an execution host.
    if (
      repo.hiddenAt ||
      repo.orcadRetained ||
      getRepoExecutionHostId(repo) !== host ||
      getRepoSshConnectionId(repo) !== (targetId ?? null) ||
      !isAbsolute(repo.path)
    ) {
      continue
    }
    const path = parentHostBrowsePath(repo.path, pathFlavor)
    const key = keyOf(path)
    if (!isAbsolute(path) || key === current || key === keyOf(repo.path)) {
      continue
    }
    const folder = folders.get(key)
    if (folder) {
      folder.count++
    } else {
      folders.set(key, { path, count: 1 })
    }
  }
  return [...folders.values()]
    .sort((a, b) => b.count - a.count || a.path.localeCompare(b.path))
    .slice(0, MAX_PROJECT_FOLDERS)
    .map(({ path }) => ({ name: path, isDirectory: true }))
}
