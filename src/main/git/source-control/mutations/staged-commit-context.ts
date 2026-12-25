import {
  COMMIT_HISTORY_MAX_COMMITS,
  formatCommitHistoryFromGitLog,
  type CommitMessageDraftContext
} from '#shared/source-control/ai/generation/commit-message-generation'
import { templateUsesSourceControlActionVariable } from '#shared/source-control/ai/recipes/source-control-ai-action-variables'

import {
  type GitRuntimeOptions,
  gitOptionsForWorktree
} from '../../command-runner/git-runtime-options'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import {
  describeMaxBufferOverflowError,
  isMaxBufferOverflowError
} from '../../command-runner/process-capture/max-buffer-overflow'
import { MAX_STAGED_COMMIT_CONTEXT_BYTES } from '../git-show-max-bytes'

const MAX_COMMIT_HISTORY_READ_BYTES = 1024 * 1024

export type GetStagedCommitContextOptions = GitRuntimeOptions & {
  /** Read `git log` only when this template is provided and references `{commitHistory}`. */
  commandInputTemplate?: string
}

async function readStagedPatch(worktreePath: string, options: GitRuntimeOptions): Promise<string> {
  try {
    const patchResult = await gitExecFileAsync(
      [
        '-c',
        'core.quotePath=false',
        'diff',
        '--cached',
        '--patch',
        '--minimal',
        '--no-color',
        '--no-ext-diff'
      ],
      {
        ...gitOptionsForWorktree(worktreePath, options),
        maxBuffer: MAX_STAGED_COMMIT_CONTEXT_BYTES
      }
    )
    return patchResult.stdout
  } catch (error) {
    if (!isMaxBufferOverflowError(error)) {
      throw error
    }
    // Oversized patches are optional context; retain the file summary instead of failing.
    console.warn(
      '[git] Staged patch too large to read; using file summary only:',
      describeMaxBufferOverflowError(error)
    )
    return ''
  }
}

async function readCommitHistory(
  worktreePath: string,
  options: GitRuntimeOptions
): Promise<string> {
  try {
    const historyResult = await gitExecFileAsync(
      [
        'log',
        '--no-show-signature',
        '--no-color',
        '--encoding=UTF-8',
        '--format=%B',
        '-z',
        `--max-count=${COMMIT_HISTORY_MAX_COMMITS}`,
        'HEAD',
        '--'
      ],
      {
        ...gitOptionsForWorktree(worktreePath, options),
        maxBuffer: MAX_COMMIT_HISTORY_READ_BYTES
      }
    )
    return formatCommitHistoryFromGitLog(historyResult.stdout)
  } catch (error) {
    if (isMaxBufferOverflowError(error)) {
      console.warn(
        '[git] Commit history too large to read; omitting commitHistory:',
        describeMaxBufferOverflowError(error)
      )
    }
    // Empty repos (unborn HEAD) and unreadable logs degrade to empty optional context.
    return ''
  }
}

export async function getStagedCommitContext(
  worktreePath: string,
  options: GetStagedCommitContextOptions = {}
): Promise<CommitMessageDraftContext | null> {
  const { commandInputTemplate, ...gitOptions } = options
  const shouldReadCommitHistory = templateUsesSourceControlActionVariable(
    commandInputTemplate,
    'commitHistory'
  )
  const branchPromise = gitExecFileAsync(['branch', '--show-current'], {
    ...gitOptionsForWorktree(worktreePath, gitOptions)
  }).catch(() => ({ stdout: '' }))
  const summaryPromise = gitExecFileAsync(
    ['-c', 'core.quotePath=false', 'diff', '--cached', '--name-status'],
    {
      ...gitOptionsForWorktree(worktreePath, gitOptions),
      maxBuffer: MAX_STAGED_COMMIT_CONTEXT_BYTES
    }
  )

  const [branchResult, summaryResult] = await Promise.all([branchPromise, summaryPromise])
  const stagedSummary = summaryResult.stdout.trim()
  if (!stagedSummary) {
    return null
  }

  const [stagedPatch, commitHistory] = await Promise.all([
    readStagedPatch(worktreePath, gitOptions),
    shouldReadCommitHistory
      ? readCommitHistory(worktreePath, gitOptions)
      : Promise.resolve(undefined)
  ])

  return {
    branch: branchResult.stdout.trim() || null,
    stagedSummary,
    stagedPatch,
    ...(commitHistory !== undefined ? { commitHistory } : {})
  }
}
