import type { Repo } from '../../../shared/repository/repo-types'
import type { LocalGitExecOptions } from '../../git/refs/resolution/repo-default-base-ref'
import { excludeSharedDirectoryLinks } from '../../git/worktrees/content-paths/shared-link-excludes'
import { resolveWorktreeIncludePaths } from '../../git/worktrees/content-paths/worktree-include-file'
import { resolveWorktreeSharedDirectories } from '../../git/worktrees/content-paths/worktree-shared-directories'
import { formatWorktreeIncludeCopyWarning } from '../linked-paths/worktree-include-copy-budget'
import {
  createWorktreeCopiedPaths,
  createWorktreeLinkedPaths,
  createWorktreeSharedPaths
} from '../linked-paths/worktree-symlinks'
import type { WorktreeCreateTimingRecorder } from './worktree-create-timing'

/** Repo-configured files a fresh checkout lacks: symlinks, shared directories and .worktreeinclude copies. */
export async function materializeWorktreeContentPaths(
  repo: Repo,
  worktreePath: string,
  localWorktreeGitOptions: LocalGitExecOptions,
  timing: Pick<WorktreeCreateTimingRecorder, 'time'>
): Promise<{ includeCopyWarning?: string }> {
  const linkedDirectories: string[] = []
  if ((repo.symlinkPaths ?? []).length > 0) {
    linkedDirectories.push(
      ...(await timing.time('create_symlinks', () =>
        createWorktreeLinkedPaths(repo.path, worktreePath, repo.symlinkPaths ?? [])
      ))
    )
  }
  // These discoveries are read-only; overlap them, but keep the shared-path
  // mutation ahead of include copies below.
  const [sharedDirectories, worktreeIncludePaths] = await Promise.all([
    timing.time('resolve_shared_directories', () =>
      resolveWorktreeSharedDirectories(repo.path, localWorktreeGitOptions)
    ),
    timing.time('resolve_worktreeinclude', () =>
      resolveWorktreeIncludePaths(repo.path, localWorktreeGitOptions)
    )
  ])
  if (sharedDirectories.length > 0) {
    linkedDirectories.push(
      ...(await timing.time('create_shared_directories', () =>
        createWorktreeSharedPaths(repo.path, worktreePath, sharedDirectories)
      ))
    )
  }
  await excludeSharedDirectoryLinks(
    repo.path,
    worktreePath,
    linkedDirectories,
    localWorktreeGitOptions
  )
  if (worktreeIncludePaths.length === 0) {
    return {}
  }
  const skippedIncludePaths = await timing.time('copy_worktreeinclude', () =>
    createWorktreeCopiedPaths(repo.path, worktreePath, worktreeIncludePaths)
  )
  const includeCopyWarning = formatWorktreeIncludeCopyWarning(skippedIncludePaths)
  if (includeCopyWarning) {
    console.warn(`[worktree-include] ${includeCopyWarning}`)
  }
  return includeCopyWarning ? { includeCopyWarning } : {}
}
