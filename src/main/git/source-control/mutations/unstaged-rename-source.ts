import { lstat } from 'node:fs/promises'
import {
  type GitRuntimeOptions,
  gitOptionsForWorktree
} from '../../command-runner/git-runtime-options'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { gitStreamStdout } from '../../command-runner/git-stream-stdout'
import { StatusPorcelainParser } from '../../../../shared/git/status/git-status-porcelain-parser'
import { encodeGitPathspecs } from '../../../../shared/git/paths/git-pathspec-stdin'
import { gitReportedPath } from '../git-pathspec'
import { worktreeHostPaths } from './tracked-restore-guard'
import { listWorktreeDiffPaths } from './worktree-diff-paths'

/** Old path by new path for each unstaged rename, paired as the Source Control list pairs them. */
export async function readUnstagedRenameSources(
  worktreePath: string,
  options: GitRuntimeOptions
): Promise<Map<string, string>> {
  // No pathspec: Git pairs a rename only when it sees both sides.
  const parser = new StatusPorcelainParser()
  await gitStreamStdout(
    [
      '-c',
      'core.quotePath=false',
      'status',
      '--porcelain=v2',
      '--untracked-files=no',
      '--ignore-submodules=all'
    ],
    {
      ...gitOptionsForWorktree(worktreePath, options),
      // Every change in the repository is listed, so the output has no useful size limit.
      maxBuffer: Number.POSITIVE_INFINITY,
      onStdout: (chunk) => {
        parser.update(chunk, 0)
      }
    }
  )
  parser.finish()
  const sources = new Map<string, string>()
  for (const entry of parser.entries) {
    if (entry.area === 'unstaged' && entry.status === 'renamed' && entry.oldPath) {
      sources.set(entry.path, entry.oldPath)
    }
  }
  return sources
}

/** Removes from the index each path Git sees as deleted; one that exists again or is already staged is left alone. */
export async function stageMissingPaths(
  worktreePath: string,
  filePaths: readonly string[],
  options: GitRuntimeOptions
): Promise<void> {
  if (filePaths.length === 0) {
    return
  }
  // `git add` stages nothing when one path is already staged or its folder is now a symlink.
  const missing = await listWorktreeDiffPaths(worktreePath, filePaths, 'D', options)
  if (missing.size === 0) {
    return
  }
  await gitExecFileAsync(['update-index', '--force-remove', '-z', '--stdin'], {
    ...gitOptionsForWorktree(worktreePath, options),
    stdin: encodeGitPathspecs(
      Array.from(missing, (filePath) => gitReportedPath(filePath, worktreePath, options))
    )
  })
}

/** Writes the index version of each path that is still missing; a path that exists again is the user's. */
export async function restoreMissingPaths(
  worktreePath: string,
  gitPaths: readonly string[],
  options: GitRuntimeOptions
): Promise<void> {
  if (gitPaths.length === 0) {
    return
  }
  try {
    // checkout-index without -f never replaces a file, unlike `git restore`.
    await gitExecFileAsync(['checkout-index', '--quiet', '-z', '--stdin'], {
      ...gitOptionsForWorktree(worktreePath, options),
      stdin: encodeGitPathspecs(gitPaths)
    })
  } catch (error) {
    // Git fails the same way for a path that exists again, which is fine, and for one it could not write.
    const { toHostPath } = worktreeHostPaths(worktreePath, options)
    try {
      await Promise.all(gitPaths.map((gitPath) => lstat(toHostPath(gitPath))))
    } catch {
      throw error
    }
  }
}
