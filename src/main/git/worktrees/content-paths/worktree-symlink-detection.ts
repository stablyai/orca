import { lstat, readlink } from 'node:fs/promises'
import { isAbsolute, resolve, sep, toNamespacedPath } from 'node:path'
import { resolveWorktreeHostPath } from '../../../../shared/git/metadata/git-metadata-path'
import type { Repo } from '../../../../shared/repository/repo-types'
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
  removalRepo?: Pick<Repo, 'path' | 'symlinkPaths'>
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
    const target = resolve(hostWorktreePath, rel)
    const verifySource = explicit && !explicit.has(rel)
    let pointer: string
    try {
      const linked = (await lstat(target)).isSymbolicLink()
      if (!linked || !verifySource) {
        return linked
      }
      pointer = await readlink(target)
    } catch (error) {
      const code = error instanceof Error && 'code' in error ? error.code : undefined
      if (!verifySource || code === 'ENOENT' || code === 'ENOTDIR') {
        return false
      }
      throw new Error(
        `Cannot verify whether the worktree contains modified or untracked files. Could not inspect "${rel}".`,
        { cause: error }
      )
    }
    // Git for Windows can ignore a junction entirely. Keep a mismatched link out of deletion.
    const source = primary && resolve(primary, rel)
    if (
      source &&
      (pointer === source ||
        (sep === '\\' &&
          isAbsolute(pointer) &&
          toNamespacedPath(pointer.replace(/[\\/]+$/, '')) === toNamespacedPath(source)))
    ) {
      return true
    }
    throw new Error(
      `Worktree has uncommitted or untracked changes. The link "${rel}" no longer matches its configured shared directory.`
    )
  })
  return safePaths.filter((_, index) => isSymlink[index])
}
