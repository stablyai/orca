import { join } from 'node:path'
import {
  type GitRuntimeOptions,
  gitOptionsForWorktree
} from '../../command-runner/git-runtime-options'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { detectConflictOperation, readOperationInProgress } from './git-conflict-operation'
import { keepCommentLines } from './prepared-commit-message'
import { invalidateGitReadCaches } from '../git-read-cache-invalidation'
import { resolveGitDir } from '../resolve-git-dir'
import { unstagedConflictResolutionsText } from './unstaged-conflict-resolutions'
import { HOST_COPY, type GitCommitOutcome } from '#shared/host-copy/host-copy'

export async function commitChanges(
  worktreePath: string,
  message: string,
  options: GitRuntimeOptions = {}
): Promise<GitCommitOutcome> {
  // A commit concludes a paused merge, cherry-pick or revert, but under git am it moves HEAD mid-run.
  if ((await readOperationInProgress(worktreePath, options)) === 'git am') {
    return { success: false, error: HOST_COPY.gitAmInProgress, errorCode: 'gitAmInProgress' }
  }
  return runCommit(worktreePath, ['commit', '-m', message], options)
}

/** Concludes a paused merge with Git's MERGE_MSG, without its "# Conflicts:" comments. */
export async function completeMerge(
  worktreePath: string,
  options: GitRuntimeOptions = {}
): Promise<GitCommitOutcome> {
  // Without MERGE_HEAD, --no-edit would commit staged changes under commit.template text.
  if ((await detectConflictOperation(worktreePath, options)) !== 'merge') {
    return { success: false, error: HOST_COPY.noMergeInProgress, errorCode: 'noMergeInProgress' }
  }
  const unstaged = await unstagedConflictResolutionsText(worktreePath, options)
  if (unstaged) {
    return { success: false, error: unstaged }
  }
  const messageFile = join(await resolveGitDir(worktreePath, options), 'MERGE_MSG')
  const restore = await keepCommentLines(messageFile, { isMerge: true })
  const cleanup = restore ? 'verbatim' : 'strip'
  const outcome = await runCommit(
    worktreePath,
    ['commit', '--no-edit', `--cleanup=${cleanup}`],
    options
  )
  if (!outcome.success) {
    await restore?.()
  }
  return outcome
}

async function runCommit(
  worktreePath: string,
  args: string[],
  options: GitRuntimeOptions
): Promise<{ success: boolean; error?: string }> {
  invalidateGitReadCaches()
  try {
    await gitExecFileAsync(args, gitOptionsForWorktree(worktreePath, options))
    return { success: true }
  } catch (error) {
    // Hook/GPG failures use stderr; nothing-to-commit output can be on stdout.
    const readStringField = (field: string): string | null => {
      if (typeof error === 'object' && error && field in error) {
        const v = (error as Record<string, unknown>)[field]
        if (typeof v === 'string' && v.length > 0) {
          return v
        }
      }
      return null
    }
    const errorMessage =
      readStringField('stderr') ??
      readStringField('stdout') ??
      (error instanceof Error ? error.message : 'Commit failed')
    return { success: false, error: errorMessage }
  } finally {
    invalidateGitReadCaches()
  }
}
