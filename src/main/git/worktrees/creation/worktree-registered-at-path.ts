import { realpath } from 'node:fs/promises'
import { posix, win32 } from 'node:path'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import { parseWslPath } from '../../../wsl/filesystem/unc-path-access'
import { getLocalWorktreePathAccess } from '../../../workspaces/removal/local-worktree-filesystem'
import { translateWslOutputPath } from '../../command-runner/host-routing/wsl-path-translation'
import { listWorktreesStrict } from '../catalog/worktree-listing'
import { areWorktreePathsEqual } from '../catalog/worktree-path-comparison'
import { getErrorCode, type GitWorktreeExecOptions } from '../worktree-operation-options'

async function resolveExistingAncestorRealpath(
  current: string,
  suffix: string[],
  fallback: string,
  realPath: (targetPath: string) => Promise<string>,
  pathLib: typeof posix | typeof win32,
  joinResolved: (resolvedAncestor: string, segments: string[]) => string
): Promise<string> {
  try {
    return joinResolved(await realPath(current), suffix)
  } catch (error) {
    const code = getErrorCode(error)
    if (code !== 'ENOENT' && code !== 'ENOTDIR') {
      return fallback
    }
    const parent = pathLib.dirname(current)
    if (parent === current) {
      return fallback
    }
    suffix.unshift(pathLib.basename(current))
    return resolveExistingAncestorRealpath(
      parent,
      suffix,
      fallback,
      realPath,
      pathLib,
      joinResolved
    )
  }
}

async function resolveWorktreeTargetPath(
  repoPath: string,
  worktreePath: string,
  options: GitWorktreeExecOptions
): Promise<string> {
  if (options.wslDistro || parseWslPath(worktreePath)) {
    const access = getLocalWorktreePathAccess(options, worktreePath)
    const pathLib =
      parseWslPath(worktreePath) || /^[A-Za-z]:[\\/]/.test(worktreePath) ? win32 : posix
    return resolveExistingAncestorRealpath(
      worktreePath,
      [],
      worktreePath,
      access.realPath,
      pathLib,
      (realGuest, segments) =>
        translateWslOutputPath(
          segments.length > 0 ? posix.join(realGuest, ...segments) : realGuest,
          repoPath,
          options
        )
    )
  }
  const pathLib = process.platform === 'win32' ? win32 : posix
  const absolute = pathLib.resolve(repoPath, worktreePath)
  return resolveExistingAncestorRealpath(absolute, [], absolute, realpath, pathLib, (real, parts) =>
    parts.length > 0 ? pathLib.join(real, ...parts) : real
  )
}

/** The linked worktree Git has registered at `worktreePath`, matched through symlinked parents. */
export async function findRegisteredWorktreeAtPath(
  repoPath: string,
  worktreePath: string,
  options: GitWorktreeExecOptions
): Promise<GitWorktreeInfo | null> {
  const resolvedTarget = await resolveWorktreeTargetPath(repoPath, worktreePath, options)
  const listed = await listWorktreesStrict(repoPath, options)
  return (
    listed.find(
      (row) =>
        !row.isMainWorktree &&
        (areWorktreePathsEqual(row.path, resolvedTarget) ||
          areWorktreePathsEqual(row.path, worktreePath))
    ) ?? null
  )
}
