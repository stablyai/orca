import { lstat, readlink, realpath } from 'node:fs/promises'
import { dirname, join, resolve, sep, toNamespacedPath } from 'node:path'
import {
  resolveGitPathValue,
  resolveWorktreeHostPath
} from '../../../../shared/git/metadata/git-metadata-path'
import { parseWslUncPath, toWindowsWslDrivePath } from '../../../../shared/file-access/wsl-paths'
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
  primaryPath?: string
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
  options: WorktreeSymlinkDetectionOptions
): Promise<boolean> {
  const path = resolve(worktree, rel)
  if (options.primaryPath === undefined) {
    return (await lstat(path)).isSymbolicLink()
  }
  if (!options.primaryPath) {
    return false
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
  // Compare the pointer rather than following it. The shared directory may already be gone.
  const pointer = await readlink(path)
  const dest = resolveGitPathValue(dirname(path), pointer, options)
  if (!dest) {
    return false
  }
  const primary = resolveWorktreeHostPath(options.primaryPath, options) ?? options.primaryPath
  const target = linkPathKey(dest)
  const matches = (base: string) => linkPathKey(resolve(base, rel)) === target
  if (!matches(primary) && !matches(await realpath(primary))) {
    return false
  }
  // A directory before ".." can be a link, which the kernel follows before going up.
  const parts = pointer.split(sep === '\\' ? /[\\/]/ : '/')
  const lastParent = parts.lastIndexOf('..')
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
    const prefix = resolveGitPathValue(dirname(path), parts.slice(0, i + 1).join('/'), options)
    if (!prefix || !(await lstat(prefix)).isDirectory()) {
      return false
    }
  }
  return true
}

export async function findExistingWorktreeSymlinkPaths(
  worktreePath: string,
  paths: readonly string[],
  options: WorktreeSymlinkDetectionOptions = {}
): Promise<string[]> {
  // Node filesystem reads need host spelling even when WSL Git reported guest paths.
  const hostWorktreePath = resolveWorktreeHostPath(worktreePath, options) ?? worktreePath
  const safePaths = paths.flatMap((rawPath) => {
    const safePath = getSafeRelativePath(rawPath)
    return safePath.safe ? [safePath.rel] : []
  })
  // Independent lstats: overlap them so slow WSL/UNC round-trips don't serialize git status.
  const isSymlink = await mapWithConcurrency(safePaths, SYMLINK_PROBE_CONCURRENCY, (rel) =>
    matchesWorktreeLink(hostWorktreePath, rel, options).catch(() => false)
  )
  return safePaths.filter((_, index) => isSymlink[index])
}
