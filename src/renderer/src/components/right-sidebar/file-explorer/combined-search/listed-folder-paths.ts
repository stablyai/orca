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

function hasAncestorIn(path: string, folders: ReadonlySet<string>): boolean {
  for (let end = path.lastIndexOf('/'); end > 0; end = path.lastIndexOf('/', end - 1)) {
    if (folders.has(path.slice(0, end))) {
      return true
    }
  }
  return false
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
    /** Only folder links and the folders below them. */
    linksOnly?: boolean
  } = {}
): string[] {
  const folders: string[] = []
  if (!worktreePath) {
    return folders
  }
  const { operationOwner, ignoredSet, linksOnly } = options
  const links = new Set<string>()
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
      if (child.isSymlink) {
        links.add(relativePath)
      }
    }
  }
  return linksOnly
    ? folders.filter((path) => links.has(path) || hasAncestorIn(path, links))
    : folders
}

/**
 * Adds opened folder links, and folders below them, to a complete walk, which skips links. A link
 * whose parent the walk did not return sits in a deleted or ignored folder, so it stays out.
 */
export function addLinkedFolders(
  walked: readonly string[],
  linked: readonly string[],
  /** The walked folder, relative to the workspace. */
  rootPath: string
): readonly string[] {
  if (linked.length === 0) {
    return walked
  }
  const kept = new Set(walked)
  // Shorter first, so a link comes before the folders below it.
  for (const path of [...linked].sort((a, b) => a.length - b.length)) {
    const parent = path.slice(0, Math.max(path.lastIndexOf('/'), 0))
    if (parent === rootPath || kept.has(parent)) {
      kept.add(path)
    }
  }
  return [...kept]
}
