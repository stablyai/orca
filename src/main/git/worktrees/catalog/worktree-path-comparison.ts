import { posix, win32 } from 'node:path'
import {
  foldDarwinPrivateTmp,
  isPosixAbsolutePath,
  isWindowsAbsolutePathLike
} from '../../../../shared/file-access/cross-platform-path'
import { foldWslUncPathCaseInsensitiveParts } from '../../../../shared/file-access/wsl-paths'
import type { GitWorktreeExecOptions } from '../worktree-operation-options'
import { translateWslOutputPaths } from '../../command-runner/host-routing/wsl-path-translation'

/** Path syntax determines case folding: preserve POSIX and WSL ext4 tails even on Windows to avoid merging checkouts. */
export function canonicalWorktreePath(pathValue: string, platform = process.platform): string {
  if (isPosixAbsolutePath(pathValue)) {
    return canonicalPosixPath(pathValue, platform)
  }
  const wslKey = wslUncComparisonKey(pathValue)
  if (wslKey) {
    return wslKey
  }
  return platform === 'win32' || looksLikeWindowsPath(pathValue)
    ? win32.normalize(win32.resolve(pathValue)).toLowerCase()
    : canonicalPosixPath(pathValue, platform)
}

function hasDotSegment(pathValue: string): boolean {
  const len = pathValue.length
  let idx = pathValue.indexOf('/.')
  while (idx !== -1) {
    const after = idx + 2
    if (after === len || pathValue.charCodeAt(after) === 47) {
      return true
    }
    if (
      pathValue.charCodeAt(after) === 46 &&
      (after + 1 === len || pathValue.charCodeAt(after + 1) === 47)
    ) {
      return true
    }
    idx = pathValue.indexOf('/.', after)
  }
  return false
}

function isAlreadyNormalizedPosixAbsolutePath(pathValue: string): boolean {
  if (pathValue.charCodeAt(0) !== 47) {
    return false
  }
  if (pathValue.length === 1) {
    return true
  }
  return (
    pathValue.charCodeAt(pathValue.length - 1) !== 47 &&
    !pathValue.includes('//') &&
    !hasDotSegment(pathValue)
  )
}

// macOS Git reports /tmp checkouts as /private/tmp.
function canonicalPosixPath(pathValue: string, platform: NodeJS.Platform): string {
  // posix.resolve already normalizes; skip it completely for already-canonical absolute POSIX paths.
  const normalized = isAlreadyNormalizedPosixAbsolutePath(pathValue)
    ? pathValue
    : posix.resolve(pathValue)
  return foldDarwinPrivateTmp(normalized, platform)
}

/** Normalize WSL UNC paths on every host, folding only the Windows-insensitive parts. */
function wslUncComparisonKey(pathValue: string): string | null {
  const folded = foldWslUncPathCaseInsensitiveParts(pathValue)
  if (!folded) {
    return null
  }
  return (foldWslUncPathCaseInsensitiveParts(win32.normalize(pathValue)) ?? folded).replace(
    /\/+$/,
    ''
  )
}

/** The platform whose comparison keys both paths share, or null when they name different filesystems. */
function sharedComparisonPlatform(
  leftPath: string,
  rightPath: string,
  platform: NodeJS.Platform
): NodeJS.Platform | null {
  const leftIsPosix = isPosixAbsolutePath(leftPath)
  if (leftIsPosix || isPosixAbsolutePath(rightPath)) {
    // win32.resolve would attach a drive to POSIX paths and manufacture cross-filesystem equality.
    return leftIsPosix && isPosixAbsolutePath(rightPath) ? platform : null
  }
  return platform === 'win32' ||
    isWindowsAbsolutePathLike(leftPath) ||
    isWindowsAbsolutePathLike(rightPath)
    ? 'win32'
    : platform
}

export function areWorktreePathsEqual(
  leftPath: string,
  rightPath: string,
  platform = process.platform
): boolean {
  if (leftPath === rightPath) {
    return true
  }
  const keyPlatform = sharedComparisonPlatform(leftPath, rightPath, platform)
  return (
    keyPlatform !== null &&
    canonicalWorktreePath(leftPath, keyPlatform) === canonicalWorktreePath(rightPath, keyPlatform)
  )
}

/**
 * Parent key of a nested `.git` segment on a canonical worktree key, or `null` when the key is at
 * a filesystem/share/distro root or does not end in a `.git` segment.
 */
function stripNestedDotGitSegmentKey(commonKey: string): string | null {
  if (commonKey.startsWith('//wsl.localhost/')) {
    if (!commonKey.endsWith('/.git')) {
      return null
    }
    const parent = commonKey.slice(0, -'/.git'.length)
    return parent.includes('/', '//wsl.localhost/'.length) ? parent : null
  }
  const { root, dir, base } = commonKey.startsWith('/')
    ? posix.parse(commonKey)
    : win32.parse(commonKey)
  return base === '.git' && dir !== root ? dir : null
}

/**
 * Strip a trailing nested `.git` path segment while preserving path spelling, or return `null`
 * when the path is at a filesystem/share/distro root or does not end in a `.git` segment.
 */
export function stripNestedDotGitSegment(
  pathValue: string,
  platform = process.platform
): string | null {
  if (isPosixAbsolutePath(pathValue)) {
    const { root, dir, base } = posix.parse(posix.resolve(pathValue))
    return base === '.git' && dir !== root ? dir : null
  }
  const wslKey = wslUncComparisonKey(pathValue)
  if (wslKey) {
    if (!wslKey.endsWith('/.git')) {
      return null
    }
    const parentKey = wslKey.slice(0, -'/.git'.length)
    if (!parentKey.includes('/', '//wsl.localhost/'.length)) {
      return null
    }
    const trimmed = pathValue.replace(/[\\/]+$/, '')
    const sepIndex = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
    return sepIndex > 0 ? trimmed.slice(0, sepIndex) : null
  }
  if (platform === 'win32' || looksLikeWindowsPath(pathValue)) {
    const { root, dir, base } = win32.parse(win32.normalize(win32.resolve(pathValue)))
    return base.toLowerCase() === '.git' && dir !== root ? dir : null
  }
  const { root, dir, base } = posix.parse(posix.resolve(pathValue))
  return base === '.git' && dir !== root ? dir : null
}

/**
 * Whether `worktreePath` names `commonDir`, either directly or after Git folds a trailing `/.git`
 * segment (`--separate-git-dir <store>/.git` lists `<store>` while `--git-common-dir` reports
 * `<store>/.git`).
 */
export function isWorktreePathForCommonDir(
  worktreePath: string,
  commonDir: string,
  platform = process.platform
): boolean {
  if (worktreePath === commonDir) {
    return true
  }
  const keyPlatform = sharedComparisonPlatform(worktreePath, commonDir, platform)
  if (keyPlatform === null) {
    return false
  }
  const worktreeKey = canonicalWorktreePath(worktreePath, keyPlatform)
  const commonKey = canonicalWorktreePath(commonDir, keyPlatform)
  if (worktreeKey === commonKey) {
    return true
  }
  const foldedCommonKey = stripNestedDotGitSegmentKey(commonKey)
  return foldedCommonKey !== null && worktreeKey === foldedCommonKey
}

/** Strict containment under the same keys as areWorktreePathsEqual. */
export function isWorktreePathDescendant(
  childPath: string,
  parentPath: string,
  platform = process.platform
): boolean {
  const keyPlatform = sharedComparisonPlatform(childPath, parentPath, platform)
  if (keyPlatform === null) {
    return false
  }
  const parent = canonicalWorktreePath(parentPath, keyPlatform)
  // POSIX and WSL UNC keys use `/`; win32-normalized keys use `\\`. Roots already end in their separator.
  const separator = parent.startsWith('/') ? '/' : '\\'
  const prefix = parent.endsWith(separator) ? parent : `${parent}${separator}`
  const child = canonicalWorktreePath(childPath, keyPlatform)
  return child.length > prefix.length && child.startsWith(prefix)
}

export function dedupeWorktreesByPath<T extends { path: string }>(
  worktrees: readonly T[],
  platform = process.platform,
  merge: (kept: T, duplicate: T) => T = (kept) => kept
): T[] {
  // Key absolute paths once; only host-dependent relative paths require pairwise comparison.
  const unique: T[] = []
  const posixKeys = new Map<string, number>()
  const windowsKeys = new Map<string, number>()
  const windowsIndexes: number[] = []
  const relativeIndexes: number[] = []
  const findMatch = (indexes: number[], pathValue: string): number | undefined =>
    indexes.find((index) => areWorktreePathsEqual(unique[index].path, pathValue, platform))

  for (const worktree of worktrees) {
    const pathValue = worktree.path
    let match: number | undefined
    if (isPosixAbsolutePath(pathValue)) {
      const key = canonicalWorktreePath(pathValue, platform)
      match = posixKeys.get(key)
      if (match === undefined) {
        posixKeys.set(key, unique.length)
      }
    } else if (platform === 'win32' || isWindowsAbsolutePathLike(pathValue)) {
      const key = canonicalWorktreePath(pathValue, 'win32')
      match = windowsKeys.get(key) ?? findMatch(relativeIndexes, pathValue)
      if (match === undefined) {
        windowsKeys.set(key, unique.length)
        windowsIndexes.push(unique.length)
      }
    } else {
      match = findMatch(relativeIndexes, pathValue) ?? findMatch(windowsIndexes, pathValue)
      if (match === undefined) {
        relativeIndexes.push(unique.length)
      }
    }
    if (match === undefined) {
      unique.push(worktree)
    } else {
      unique[match] = merge(unique[match], worktree)
    }
  }
  return unique
}

function looksLikeWindowsPath(pathValue: string): boolean {
  return isWindowsAbsolutePathLike(pathValue)
}

export function resolveRevParsePath(repoPath: string, value: string): string {
  if (posix.isAbsolute(value) || win32.isAbsolute(value)) {
    return value
  }
  // Old git ignores `--path-format=absolute`, so resolve a relative toplevel/git-dir against the scanned repo path.
  return looksLikeWindowsPath(repoPath)
    ? win32.resolve(repoPath, value)
    : posix.resolve(repoPath, value)
}

/**
 * Prefer the backlink spelling `git worktree list` keys rows by, only when it differs from --show-toplevel
 * by case or Unicode form (macOS precomposeunicode registers NFC while the toplevel keeps on-disk NFD).
 */
export function resolveRegisteredWorktreePath(
  backlinkFile: string,
  gitDir: string,
  topLevel: string
): string {
  const backlink = backlinkFile.trimEnd().replace(/\/\.git$/, '')
  // Skip fs.realpath: it would restore the on-disk spelling; the check below rejects any other divergence from Git.
  const candidate = win32.isAbsolute(backlink) ? backlink : posix.normalize(`${gitDir}/${backlink}`)
  return candidate.normalize('NFC').toLowerCase() === topLevel.normalize('NFC').toLowerCase()
    ? candidate
    : topLevel
}

export function translateWorktreePath(
  worktreePath: string,
  repoPath: string,
  options: GitWorktreeExecOptions = {}
): string {
  const prefix = 'worktree '
  const translated = translateWslOutputPaths(`${prefix}${worktreePath}`, repoPath, options)
  return translated.startsWith(prefix) ? translated.slice(prefix.length) : worktreePath
}

/** A Windows drive path as Git lists it (`C:/…`); worktree ids use that spelling (#57602). */
export function gitListingDrivePathSpelling(path: string): string {
  return /^[A-Za-z]:\\/.test(path) ? path.replace(/\\/g, '/') : path
}
