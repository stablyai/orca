import { readFile, stat } from 'node:fs/promises'
import type { Repo } from '#shared/repository/repo-types'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { isUnavailablePathError } from '../../../filesystem/path-availability-watch'
import { isValidGitDirectory } from '../../../git/source-control/resolve-git-dir'
import { isWslBackedPath } from '../../../wsl/filesystem/wsl-mapped-drive-last-known'
import {
  getRuntimePathBasename,
  normalizeRuntimePathSeparators,
  resolveRuntimePath
} from '#shared/file-access/cross-platform-path'

function runtimeDirname(pathValue: string): string {
  const normalized = normalizeRuntimePathSeparators(pathValue).replace(/\/+$/, '')
  const index = normalized.lastIndexOf('/')
  if (index === -1) {
    return '.'
  }
  if (index === 0) {
    return '/'
  }
  return normalized.slice(0, index)
}

type WorktreeCommonGitDirectory =
  | {
      kind: 'resolved'
      path: string
      /** Set when `.git` points straight at the common dir: this checkout, not the common dir's parent, is the main row. */
      primaryCheckoutPath?: string
    }
  | { kind: 'unavailable' }

export async function resolveWorktreeCommonGitDirectory(
  repo: Repo
): Promise<WorktreeCommonGitDirectory | null> {
  const dotGitPath = resolveRuntimePath(repo.path, '.git')
  const dotGitStat = await stat(dotGitPath).catch((error: unknown) => {
    if (!isUnavailablePathError(error)) {
      console.warn(`[worktree-base-watcher] cannot stat git marker for ${repo.id}:`, error)
      return undefined
    }
    return null
  })
  if (dotGitStat === null) {
    // A bare repository has HEAD at its root, with no .git marker to wait for.
    try {
      return (await stat(resolveRuntimePath(repo.path, 'HEAD'))).isFile()
        ? null
        : { kind: 'unavailable' }
    } catch (error) {
      return isUnavailablePathError(error) ? { kind: 'unavailable' } : null
    }
  }
  if (!dotGitStat) {
    return null
  }
  if (dotGitStat.isDirectory()) {
    return { kind: 'resolved', path: dotGitPath }
  }
  if (!dotGitStat.isFile()) {
    return null
  }
  try {
    const content = await readFile(dotGitPath, 'utf8')
    const gitDir = content.match(/^gitdir:\s*(.+)\s*$/m)?.[1]?.trim()
    if (!gitDir) {
      return null
    }
    const resolvedGitDir = resolveRuntimePath(repo.path, gitDir)
    const parent = runtimeDirname(resolvedGitDir)
    if (getRuntimePathBasename(parent) === 'worktrees') {
      const commondirAbsent =
        !isWslBackedPath(resolvedGitDir) &&
        (await stat(resolveRuntimePath(resolvedGitDir, 'commondir')).then(
          () => false,
          isDefinitiveAbsence
        ))
      if (!commondirAbsent || !(await isValidGitDirectory(resolvedGitDir))) {
        return { kind: 'resolved', path: runtimeDirname(parent) }
      }
    }
    return { kind: 'resolved', path: resolvedGitDir, primaryCheckoutPath: repo.path }
  } catch (error) {
    if (isUnavailablePathError(error)) {
      return { kind: 'unavailable' }
    }
    console.warn(`[worktree-base-watcher] cannot resolve git common dir for ${repo.id}:`, error)
    return null
  }
}
