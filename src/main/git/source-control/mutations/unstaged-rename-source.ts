import { lstat } from 'node:fs/promises'
import {
  type GitRuntimeOptions,
  gitOptionsForWorktree
} from '../../command-runner/git-runtime-options'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { gitStreamStdout } from '../../command-runner/git-stream-stdout'
import { StatusPorcelainParser } from '../../../../shared/git/status/git-status-porcelain-parser'
import { encodeGitPathspecs } from '../../../../shared/git/paths/git-pathspec-stdin'
import { resolveWorktreeHostPath } from '../../../../shared/git/metadata/git-metadata-path'
import { gitPathOnHost } from './tracked-restore-guard'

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
    const hostWorktree = resolveWorktreeHostPath(worktreePath, options) ?? worktreePath
    try {
      await Promise.all(gitPaths.map((gitPath) => lstat(gitPathOnHost(hostWorktree, gitPath))))
    } catch {
      throw error
    }
  }
}
