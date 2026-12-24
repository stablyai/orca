import { basename, joinPath } from '@/lib/path'
import {
  isPathInsideOrEqual,
  relativePathInsideRoot,
  splitPathSegments
} from '../../../../../../shared/file-access/cross-platform-path'
import { shouldIncludeFileExplorerEntry } from '../tree/file-explorer-entries'
import type { DirCache } from '../tree/file-explorer-types'

export function isPathEqualOrDescendant(candidatePath: string, targetPath: string): boolean {
  return isPathInsideOrEqual(targetPath, candidatePath)
}

/**
 * Paths are re-spelled on the root's separators so they match rows. The explorer never lists
 * .git, nor node_modules while ignored files are hidden, so a reveal below one stops at the
 * folder holding it.
 */
export function getRevealTarget(
  rootPath: string,
  filePath: string,
  showGitIgnoredFiles: boolean
): { targetPath: string; ancestorDirs: string[] } | null {
  const relativePath = relativePathInsideRoot(rootPath, filePath)
  if (relativePath === null) {
    return null
  }
  const ancestorDirs: string[] = []
  for (const name of splitPathSegments(relativePath, rootPath).slice(0, -1)) {
    if (
      (!showGitIgnoredFiles && name === 'node_modules') ||
      !shouldIncludeFileExplorerEntry({ name, isDirectory: true, isSymlink: false })
    ) {
      // When the root holds it there is nothing to select: the root is not a row.
      const holderPath = ancestorDirs.pop()
      return holderPath === undefined ? null : { targetPath: holderPath, ancestorDirs }
    }
    ancestorDirs.push(joinPath(ancestorDirs.at(-1) ?? rootPath, name))
  }
  return { targetPath: joinPath(rootPath, relativePath), ancestorDirs }
}

export type ListedRevealTarget = {
  targetPath: string
  ancestorDirs: string[]
  /** Leading ancestors whose parent listing confirmed their spelling; later ones wait for a read. */
  listedAncestorCount: number
}

function findListedChildPath(listing: DirCache, path: string): string | null {
  if (listing.children.some((child) => child.path === path)) {
    return path
  }
  const name = basename(path).normalize('NFC')
  return listing.children.find((child) => child.name.normalize('NFC') === name)?.path ?? null
}

/**
 * macOS lists a decomposed name for a composed request. Re-spell each step on what its parent
 * listed so expansion, selection and row lookups all use the key the tree holds. A step the
 * parent has not listed yet is re-based on the listed parent so a further page can be read.
 */
export function resolveListedRevealTarget(
  target: ListedRevealTarget,
  rootPath: string,
  dirCache: Readonly<Record<string, DirCache>>,
  { foldUnicode, loadingDirPaths }: { foldUnicode: boolean; loadingDirPaths?: ReadonlySet<string> }
): ListedRevealTarget {
  if (!foldUnicode) {
    return target
  }
  const ancestorDirs = [...target.ancestorDirs]
  let parentPath = rootPath
  let listedAncestorCount = 0
  for (const [index, path] of ancestorDirs.entries()) {
    const listing = dirCache[parentPath]
    if (!listing) {
      break
    }
    const listedPath = findListedChildPath(listing, path)
    ancestorDirs[index] = listedPath ?? joinPath(parentPath, basename(path))
    // A read in flight may still list it: a first read's empty placeholder is not a listing.
    if (listedPath === null && (listing.more || loadingDirPaths?.has(parentPath))) {
      break
    }
    parentPath = ancestorDirs[index]
    listedAncestorCount = index + 1
  }
  // The root itself is not one of its own children.
  const targetListing =
    listedAncestorCount === ancestorDirs.length && target.targetPath !== rootPath
      ? dirCache[parentPath]
      : undefined
  const targetPath = targetListing
    ? (findListedChildPath(targetListing, target.targetPath) ??
      joinPath(parentPath, basename(target.targetPath)))
    : target.targetPath
  return { targetPath, ancestorDirs, listedAncestorCount }
}
