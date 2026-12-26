import { lstat, readlink, realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, parse, resolve, sep, toNamespacedPath } from 'node:path'
import { parseWslUncPath, wslUncPathToLinux } from '../../../../shared/file-access/wsl-paths'
import { stripWin32LongPathPrefix } from '../../../../shared/file-access/windows-path-access'
import { resolveWorktreeHostPath } from '../../../../shared/git/metadata/git-metadata-path'
import type { Repo } from '../../../../shared/repository/repo-types'
import { mapWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'

// Keep read-only symlink detection independent of APFS materialization and child-process imports.

export type SafeRelativePathResult = { safe: true; rel: string } | { safe: false }

// isAbsolute misses drive-relative C:foo, which still escapes the worktree on Windows.
const WINDOWS_DRIVE_DESIGNATOR = /^[a-zA-Z]:/
const SYMLINK_PROBE_CONCURRENCY = 8

export type SafeRelativePathOptions = {
  preserveEdgeSpaces?: boolean
}

export function getSafeRelativePath(
  rawPath: string,
  options: SafeRelativePathOptions = {}
): SafeRelativePathResult {
  // Strip either separator style before validating so host syntax cannot change the verdict.
  const rel = (options.preserveEdgeSpaces ? rawPath : rawPath.trim()).replace(/^[\\/]+/, '')
  // Validate both separator styles and drive prefixes after ./ normalization on every host.
  const segments = rel.split(/[\\/]/).filter((segment) => segment !== '' && segment !== '.')
  const trimmedSegments = rawPath
    .trim()
    .replace(/^[\\/]+/, '')
    .split(/[\\/]/)
    .filter((segment) => segment !== '' && segment !== '.')
  if (
    rel.trim().length === 0 ||
    trimmedSegments.length === 0 ||
    WINDOWS_DRIVE_DESIGNATOR.test(trimmedSegments[0]) ||
    trimmedSegments.includes('..')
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
  // Win32 can drop a trailing space, which would open a different file.
  if (options.preserveEdgeSpaces && sep === '\\' && gitRel.endsWith(' ')) {
    return { safe: false }
  }
  return gitRel ? { safe: true, rel: gitRel } : { safe: false }
}

export type WorktreeSymlinkDetectionOptions = {
  /** Distro that spelled `worktreePath`, for a Windows host reopening a guest path. */
  wslDistro?: string
  removalRepo?: Pick<Repo, 'path' | 'symlinkPaths'>
  excludeTracked?: (links: string[]) => Promise<string[]>
}

async function matchesSharedDirectory(
  link: string,
  pointer: string,
  source: string
): Promise<boolean> {
  if (pointer === source) {
    return true
  }
  // A rooted link without a drive must be resolved on the link's volume.
  const rooted = sep === '\\' && parse(pointer).root.length === 1
  const destination = rooted ? parse(link).root + pointer.slice(1) : pointer
  if (sep === '\\') {
    if (!isAbsolute(destination) && WINDOWS_DRIVE_DESIGNATOR.test(destination)) {
      return false
    }
    if (isAbsolute(destination)) {
      const target = toNamespacedPath(destination.replace(/[\\/]+$/, ''))
      const expected = toNamespacedPath(source)
      if (!rooted && target === expected) {
        return true
      }
      const root = (path: string) => parse(stripWin32LongPathPrefix(path)).root.toLowerCase()
      if (root(target) !== root(expected)) {
        const guest = parseWslUncPath(source)
        if (!guest || !wslUncPathToLinux(destination, guest.distro)) {
          return false
        }
      }
    }
  }
  try {
    // Let the filesystem resolve '..' after intermediate symlinks.
    const [actual, expected] = await Promise.all([realpath(link), realpath(source)])
    return actual === expected
  } catch (error) {
    if (
      !(error instanceof Error && 'code' in error && error.code === 'ENOENT') ||
      basename(pointer) !== basename(source)
    ) {
      return false
    }
    // A shared directory may have disappeared since the link was created.
    const targetPath = isAbsolute(destination) ? destination : dirname(link) + sep + pointer
    const [actual, expected] = await Promise.all(
      [dirname(targetPath), dirname(source)].map(async (path) => realpath(path).catch(() => null))
    )
    return actual !== null && actual === expected
  }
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
  const repo = options.removalRepo
  const primary = repo && resolveWorktreeHostPath(repo.path, options)
  const explicit =
    repo &&
    new Set(
      repo.symlinkPaths?.map((path) => {
        const safe = getSafeRelativePath(path)
        return safe.safe ? safe.rel : undefined
      })
    )
  const isSymlink = await mapWithConcurrency(safePaths, SYMLINK_PROBE_CONCURRENCY, async (rel) => {
    try {
      // A symlinked parent redirects cleanup into another directory.
      for (let end = rel.indexOf('/'); repo && end > 0; end = rel.indexOf('/', end + 1)) {
        if ((await lstat(resolve(hostWorktreePath, rel.slice(0, end)))).isSymbolicLink()) {
          return false
        }
      }
      return (await lstat(resolve(hostWorktreePath, rel))).isSymbolicLink()
    } catch (error) {
      const code = error instanceof Error && 'code' in error ? error.code : undefined
      if (!repo || explicit?.has(rel) || code === 'ENOENT' || code === 'ENOTDIR') {
        return false
      }
      throw new Error(
        `Cannot verify whether the worktree contains modified or untracked files. Could not inspect "${rel}".`,
        { cause: error }
      )
    }
  })
  const found = safePaths.filter((_, index) => isSymlink[index])
  const links = options.excludeTracked && found.length ? await options.excludeTracked(found) : found
  if (!explicit) {
    return links
  }
  const verified = await mapWithConcurrency(links, SYMLINK_PROBE_CONCURRENCY, async (rel) => {
    if (explicit.has(rel)) {
      return true
    }
    const target = resolve(hostWorktreePath, rel)
    const source = primary && resolve(primary, rel)
    const pointer = await readlink(target).catch(() => null)
    if (!source || !pointer || !(await matchesSharedDirectory(target, pointer, source))) {
      throw new Error(
        `Worktree has uncommitted or untracked changes. The link "${rel}" no longer matches its configured shared directory.`
      )
    }
    return true
  })
  return links.filter((_, index) => verified[index])
}
