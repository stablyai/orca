import type { CommitMessageDraftContext } from '../../../../shared/source-control/ai/generation/commit-message-generation'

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

/** The staged delta's paths, modes and full object IDs, without reading patch bodies. */
export async function getStagedCommitRevision(
  worktreePath: string,
  options: GitRuntimeOptions
): Promise<string> {
  const { stdout } = await gitExecFileAsync(
    [
      '-c',
      'core.quotePath=true',
      'diff',
      '--cached',
      '--raw',
      '--no-abbrev',
      '--no-renames',
      '--no-relative',
      '--ignore-submodules=dirty',
      '--'
    ],
    { ...gitOptionsForWorktree(worktreePath, options), maxBuffer: MAX_STAGED_COMMIT_CONTEXT_BYTES }
  )
  return stdout
}

export async function getStagedCommitContext(
  worktreePath: string,
  options: GitRuntimeOptions = {}
): Promise<CommitMessageDraftContext | null> {
  const branchPromise = gitExecFileAsync(['branch', '--show-current'], {
    ...gitOptionsForWorktree(worktreePath, options)
  }).catch(() => ({ stdout: '' }))
  // Submodule ignore settings would hide staged pointers that the commit still records.
  const stagedDiff = ['-c', 'core.quotePath=false', 'diff', '--cached', '--ignore-submodules=dirty']
  const summaryPromise = gitExecFileAsync([...stagedDiff, '--name-status'], {
    ...gitOptionsForWorktree(worktreePath, options),
    maxBuffer: MAX_STAGED_COMMIT_CONTEXT_BYTES
  })

  const [branchResult, summaryResult] = await Promise.all([branchPromise, summaryPromise])
  const stagedSummary = summaryResult.stdout.trim()
  if (!stagedSummary) {
    return null
  }

  let stagedPatch = ''
  try {
    const patchResult = await gitExecFileAsync(
      [...stagedDiff, '--patch', '--minimal', '--no-color', '--no-ext-diff'],
      {
        ...gitOptionsForWorktree(worktreePath, options),
        maxBuffer: MAX_STAGED_COMMIT_CONTEXT_BYTES
      }
    )
    stagedPatch = patchResult.stdout
  } catch (error) {
    if (!isMaxBufferOverflowError(error)) {
      throw error
    }
    // Oversized patches are optional context; retain the file summary instead of failing.
    console.warn(
      '[git] Staged patch too large to read; using file summary only:',
      describeMaxBufferOverflowError(error)
    )
  }

  return {
    branch: branchResult.stdout.trim() || null,
    stagedSummary,
    stagedPatch
  }
}
