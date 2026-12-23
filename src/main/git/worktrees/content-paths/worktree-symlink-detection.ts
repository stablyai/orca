import { lstat, readlink, realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve, sep, toNamespacedPath } from 'node:path'
import {
  resolveGitPathValue,
  resolveWorktreeHostPath
} from '../../../../shared/git/metadata/git-metadata-path'
import { parseWslUncPath, toWindowsWslDrivePath } from '../../../../shared/file-access/wsl-paths'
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

export type WorktreeSymlinkDetectionOptions = {
  /** Distro that spelled `worktreePath`, for a Windows host reopening a guest path. */
  wslDistro?: string
  primaryPath?: string | null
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
  checkoutPrimary?: () => Promise<string | null>
): Promise<boolean> {
  const path = resolve(worktree, rel)
  if (options.primaryPath === undefined && !checkoutPrimary) {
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
  const root = options.primaryPath ?? (await checkoutPrimary?.())
  if (!root) {
    return false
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
  const primary = resolveWorktreeHostPath(root, options) ?? root
  const target = linkPathKey(dest)
  const matches = (base: string) => linkPathKey(resolve(base, rel)) === target
  if (!matches(primary) && !matches(await realpath(primary))) {
    return false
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
  return true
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
  let primary: Promise<string | null> | undefined
  // Resolve only if a candidate exists. A new status must notice a replacement checkout.
  const checkoutPrimary = () =>
    (primary ??= resolveGitCommonDirectory(hostWorktreePath, { wslDistro: options.wslDistro }).then(
      (common) =>
        common && basename(common) === '.git' && dirname(common) !== hostWorktreePath
          ? dirname(common)
          : null
    ))
  // Independent lstats: overlap them so slow WSL/UNC round-trips don't serialize git status.
  const isSymlink = await mapWithConcurrency(
    safePaths,
    SYMLINK_PROBE_CONCURRENCY,
    ({ rel, verify }) =>
      matchesWorktreeLink(
        hostWorktreePath,
        rel,
        options,
        verify ? checkoutPrimary : undefined
      ).catch(() => false)
  )
  return safePaths.flatMap(({ rel }, index) => (isSymlink[index] ? [rel] : []))
}
