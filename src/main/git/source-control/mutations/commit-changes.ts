import {
  type GitRuntimeOptions,
  gitOptionsForWorktree
} from '../../command-runner/git-runtime-options'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { detectConflictOperation, readOperationInProgress } from './git-conflict-operation'
import { invalidateGitReadCaches } from '../git-read-cache-invalidation'
import { HOST_COPY, type GitCommitOutcome } from '../../../../shared/host-copy/host-copy'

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

/** Concludes a paused merge with Git's MERGE_MSG; strip drops its "# Conflicts:" comments like an editor commit would. */
export async function completeMerge(
  worktreePath: string,
  options: GitRuntimeOptions = {}
): Promise<GitCommitOutcome> {
  // Without MERGE_HEAD, --no-edit would commit staged changes under commit.template text.
  if ((await detectConflictOperation(worktreePath, options)) !== 'merge') {
    return { success: false, error: HOST_COPY.noMergeInProgress, errorCode: 'noMergeInProgress' }
  }
  return runCommit(worktreePath, ['commit', '--no-edit', '--cleanup=strip'], options)
}

async function runCommit(
  worktreePath: string,
  args: string[],
  options: GitRuntimeOptions
): Promise<{ success: boolean; error?: string; sha?: string }> {
  invalidateGitReadCaches()
  try {
    try {
      await gitExecFileAsync(args, gitOptionsForWorktree(worktreePath, options))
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
    }
    // The commit already exists; a failed HEAD read (an aborting signal, say) must not report it as
    // failed. The SHA is best effort: another process can still move HEAD between the two calls.
    try {
      const { stdout } = await gitExecFileAsync(['rev-parse', '--verify', 'HEAD'], {
        ...gitOptionsForWorktree(worktreePath, options)
      })
      const sha = stdout.trim()
      return { success: true, ...(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(sha) ? { sha } : {}) }
    } catch {
      return { success: true }
    }
  } finally {
    invalidateGitReadCaches()
  }
}
