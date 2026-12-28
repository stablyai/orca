import { getRelativePathInsideRoot } from '@/lib/path'
import { isPathIgnored } from '../../../../../../shared/git/status/git-path-decoration'
import type { DirCache, FileExplorerOperationOwner } from '@/lib/files/explorer/file-explorer-types'

function sameOwner(
  a: FileExplorerOperationOwner | undefined,
  b: FileExplorerOperationOwner | undefined
): boolean {
  if (!a || !b) {
    // Why: an entry without an owner is not proven foreign; the path check below still applies.
    return true
  }
  return JSON.stringify(a) === JSON.stringify(b)
}

/**
 * Folders the tree has already listed under the active workspace, as paths relative to it.
 * Why: local workspaces share one owner key, so the cache can still hold another workspace's
 * tree. Relative paths are derived from the active root, not copied, because a nested workspace
 * (`/repo` then `/repo/sub`) would otherwise reveal `/repo/sub/sub/...`.
 */
export function collectListedFolders(
  dirCache: Record<string, DirCache>,
  worktreePath: string | null,
  options: {
    operationOwner?: FileExplorerOperationOwner
    /** Ignored paths the tree knows about; cached ignored folders are dropped before ranking. */
    ignoredSet?: Set<string>
  } = {}
): string[] {
  const folders: string[] = []
  if (!worktreePath) {
    return folders
  }
  const { operationOwner, ignoredSet } = options
  for (const cache of Object.values(dirCache)) {
    if (!sameOwner(cache.operationOwner, operationOwner)) {
      continue
    }
    for (const child of cache.children) {
      if (!child.isDirectory || child.outsideProject) {
        continue
      }
      if (!sameOwner(child.operationOwner, operationOwner)) {
        continue
      }
      const relativePath = getRelativePathInsideRoot(child.path, worktreePath)
      if (!relativePath) {
        continue
      }
      if (ignoredSet && isPathIgnored(ignoredSet, relativePath)) {
        continue
      }
      folders.push(relativePath)
    }
  }
  return folders
}
