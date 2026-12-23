import { lstat, readlink, realpath } from 'node:fs/promises'
import {
  basename,
  dirname,
  isAbsolute,
  join,
  parse,
  resolve,
  sep,
  toNamespacedPath
} from 'node:path'
import {
  resolveGitPathValue,
  resolveWorktreeHostPath
} from '../../../../shared/git/metadata/git-metadata-path'
import { parseWslUncPath, toWindowsWslDrivePath } from '../../../../shared/file-access/wsl-paths'
import { stripWin32LongPathPrefix } from '../../../../shared/file-access/windows-path-access'
import { readGitfileTarget } from '../creation/checkout-dir-from-files'
import { resolveGitCommonDirectory } from '../../../../shared/git/metadata/git-common-directory'
import { gitRepositoryPathKey } from '../../../../shared/git/metadata/git-repository-path-key'
import { mapWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'

// Keep read-only symlink detection independent of APFS materialization and child-process imports.

export type SafeRelativePathResult = { safe: true; rel: string } | { safe: false }

// isAbsolute misses drive-relative C:foo, which still escapes the worktree on Windows.
const WINDOWS_DRIVE_DESIGNATOR = /^[a-zA-Z]:/
const SYMLINK_PROBE_CONCURRENCY = 8

export function getSafeRelativePath(rawPath: string): SafeRelativePathResult {
  // Strip either separator style before validating so host syntax cannot change the verdict.
  const rel = rawPath.trim().replace(/^[\\/]+/, '')
  // Validate both separator styles and drive prefixes after ./ normalization on every host.
  const segments = rel.split(/[\\/]/).filter((segment) => segment !== '' && segment !== '.')
  if (
    segments.length === 0 ||
    WINDOWS_DRIVE_DESIGNATOR.test(segments[0]) ||
    segments.includes('..')
  ) {
    return { safe: false }
  }
  // Match Git's normalized spelling, using only separators the host filesystem resolves.
  const gitRel =
    sep === '\\'
      ? segments.join('/')
      : rel
          .split('/')
          .filter((segment) => segment !== '' && segment !== '.')
          .join('/')
  return gitRel ? { safe: true, rel: gitRel } : { safe: false }
}

// A replacement checkout can acquire the same path and link target during the cache lifetime.
export async function sharedLinkIdentity(path: string): Promise<string | null> {
  const link = await lstat(path, { bigint: true }).catch(() => null)
  return link?.isSymbolicLink() && link.ino !== 0n
    ? `${link.dev}:${link.ino}:${link.ctimeNs}:${link.birthtimeNs}`
    : null
}

export type WorktreeSymlinkDetectionOptions = {
  /** Distro that spelled `worktreePath`, for a Windows host reopening a guest path. */
  wslDistro?: string
  primaryPath?: string | null
  createdLinkIds?: ReadonlyMap<string, string>
}

function linkPathKey(path: string): string {
  const guest = process.platform === 'win32' ? parseWslUncPath(path) : null
  const drive = guest && toWindowsWslDrivePath(guest.linuxPath)
  return gitRepositoryPathKey(toNamespacedPath(resolve(drive ?? path)))
}

// A configured name alone cannot authorize removing a user's link.
export async function matchesWorktreeLink(
  worktree: string,
  rel: string,
  options: WorktreeSymlinkDetectionOptions,
  checkoutCommon?: () => Promise<string | null>
): Promise<boolean> {
  const path = resolve(worktree, rel)
  if (options.primaryPath === undefined && !checkoutCommon) {
    return (await lstat(path)).isSymbolicLink()
  }
  let parent = worktree
  for (const part of rel.split('/').slice(0, -1)) {
    parent = join(parent, part)
    if (!(await lstat(parent)).isDirectory()) {
      return false
    }
  }
  if (!(await lstat(path)).isSymbolicLink()) {
    return false
  }
  // Force deletion can detach any configured link beneath verified parents.
  if (options.primaryPath === null) {
    return true
  }
  // Compare the pointer rather than following it. The shared directory may already be gone.
  const pointer = await readlink(path)
  const parts = pointer.split(sep === '\\' ? /[\\/]/ : '/')
  const lastParent = parts.lastIndexOf('..')
  // A relative ".." traverses the physical parent, even when the checkout lives under an alias.
  const base =
    lastParent !== -1 && !isAbsolute(pointer) ? await realpath(dirname(path)) : dirname(path)
  const dest = resolveGitPathValue(base, pointer, options)
  if (!dest) {
    return false
  }
  const target = linkPathKey(dest)
  const matches = (base: string) => linkPathKey(resolve(base, rel)) === target
  if (options.primaryPath) {
    const primary = resolveWorktreeHostPath(options.primaryPath, options) ?? options.primaryPath
    if (!matches(primary) && !matches(await realpath(primary))) {
      return false
    }
  } else {
    const common = await checkoutCommon?.()
    if (!common) {
      return false
    }
    const primary = dirname(common)
    if (basename(common) !== '.git' || (!matches(primary) && !matches(await realpath(primary)))) {
      // A separate Git directory needs the primary checkout's own marker to point back.
      let candidate = dest
      for (const _part of rel.split('/')) {
        candidate = dirname(candidate)
      }
      if (!matches(candidate) || linkPathKey(candidate) === linkPathKey(worktree)) {
        return false
      }
      // A link to another share must not trigger a metadata read there.
      if (process.platform === 'win32') {
        const volume = (path: string) => linkPathKey(parse(stripWin32LongPathPrefix(path)).root)
        if (volume(candidate) !== volume(common) && volume(candidate) !== volume(worktree)) {
          return false
        }
      }
      const marker = join(candidate, '.git')
      if (!(await lstat(marker)).isFile()) {
        return false
      }
      const pointed = await readGitfileTarget(
        marker,
        (path) => resolveWorktreeHostPath(path, options) ?? path
      )
      if (!pointed || linkPathKey(pointed) !== linkPathKey(common)) {
        return false
      }
    } else if (linkPathKey(primary) === linkPathKey(worktree)) {
      return false
    }
  }
  // A directory before ".." can be a link, which the kernel follows before going up.
  for (let i = 0; i < lastParent; i++) {
    const part = parts[i]
    if (
      !part ||
      part === '.' ||
      part === '..' ||
      (sep === '\\' && i === 0 && WINDOWS_DRIVE_DESIGNATOR.test(part))
    ) {
      continue
    }
    const prefix = resolveGitPathValue(base, parts.slice(0, i + 1).join('/'), options)
    if (!prefix || !(await lstat(prefix)).isDirectory()) {
      return false
    }
  }
  const expected = options.createdLinkIds?.get(rel)
  return !expected || (await sharedLinkIdentity(path)) === expected
}

export type SharedLinkOptions = {
  sharedLinkPaths?: readonly string[]
  /** A checkout-only setting requires a link to the primary on the same host. */
  checkoutLinkPaths?: readonly string[]
}

export async function findExistingWorktreeSymlinkPaths(
  worktreePath: string,
  paths: readonly string[],
  options: WorktreeSymlinkDetectionOptions & Pick<SharedLinkOptions, 'checkoutLinkPaths'> = {}
): Promise<string[]> {
  // Node filesystem reads need host spelling even when WSL Git reported guest paths.
  const hostWorktreePath = resolveWorktreeHostPath(worktreePath, options) ?? worktreePath
  const checkout = options.checkoutLinkPaths
  const stored = checkout?.length ? new Set(paths) : null
  const all = checkout?.length ? Array.from(new Set([...paths, ...checkout])) : paths
  const safePaths = all.flatMap((rawPath) => {
    const safePath = getSafeRelativePath(rawPath)
    return safePath.safe
      ? [{ rel: safePath.rel, verify: stored !== null && !stored.has(rawPath) }]
      : []
  })
  let common: Promise<string | null> | undefined
  const checkoutCommon = () =>
    (common ??= resolveGitCommonDirectory(hostWorktreePath, { wslDistro: options.wslDistro }))
  // Independent lstats: overlap them so slow WSL/UNC round-trips don't serialize git status.
  const isSymlink = await mapWithConcurrency(
    safePaths,
    SYMLINK_PROBE_CONCURRENCY,
    ({ rel, verify }) =>
      matchesWorktreeLink(
        hostWorktreePath,
        rel,
        options,
        verify ? checkoutCommon : undefined
      ).catch(() => false)
  )
  return safePaths.flatMap(({ rel }, index) => (isSymlink[index] ? [rel] : []))
}
