import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import {
  type GitRuntimeOptions,
  gitOptionsForWorktree,
  reflogActionEnv
} from '../../command-runner/git-runtime-options'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { detectConflictOperation, readOperationInProgress } from './git-conflict-operation'
import { keepCommentLines } from './prepared-commit-message'
import { invalidateGitReadCaches } from '../git-read-cache-invalidation'
import { resolveGitDir } from '../resolve-git-dir'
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
  return runCommit(
    worktreePath,
    ['commit', '-m', message],
    options,
    `commit (orca ${randomUUID()})`
  )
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
  options: GitRuntimeOptions,
  reflogAction?: string
): Promise<GitCommitOutcome> {
  invalidateGitReadCaches()
  try {
    try {
      await gitExecFileAsync(args, {
        ...gitOptionsForWorktree(worktreePath, options),
        ...(reflogAction ? { env: reflogActionEnv(reflogAction) } : {})
      })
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
    if (!reflogAction) {
      return { success: true }
    }
    // 提交钩子或其他进程可能已移动 HEAD，只有最新记录属于本次提交才返回提交号。
    try {
      const { stdout } = await gitExecFileAsync(
        ['reflog', 'show', '--no-show-signature', '-n', '1', '--format=%H%x00%gs', 'HEAD', '--'],
        gitOptionsForWorktree(worktreePath, options)
      )
      const [sha, subject] = stdout.split('\0')
      return subject?.startsWith(`${reflogAction}: `) && /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(sha)
        ? { success: true, sha }
        : { success: true }
    } catch {
      return { success: true }
    }
  } finally {
    invalidateGitReadCaches()
  }
}
