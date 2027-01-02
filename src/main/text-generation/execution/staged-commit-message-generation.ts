import type { CommitMessageDraftContext } from '#shared/source-control/ai/generation/commit-message-generation'
import { textGenerationFailure } from '#shared/text-generation/text-generation-failure-copy'
import type { GitRuntimeOptions } from '../../git/command-runner/git-runtime-options'
import {
  getStagedCommitContext,
  getStagedCommitRevision
} from '../../git/source-control/mutations/staged-commit-context'
import type { GenerateCommitMessageResult } from '../source-control-text-generation-types'
import {
  CANCELED_GENERATION_RESULT,
  runCancelableLocalGeneration
} from './source-control-generation-lanes'

function stagedChangesReadFailure(error: unknown): GenerateCommitMessageResult {
  console.error('[git] Failed to read staged commit context:', error)
  return { success: false, ...textGenerationFailure('stagedChangesReadFailed') }
}

export function runStagedCommitMessageGeneration(
  worktreePath: string,
  gitOptions: GitRuntimeOptions,
  generate: (
    context: CommitMessageDraftContext,
    isCanceled: () => boolean
  ) => Promise<GenerateCommitMessageResult>
): Promise<GenerateCommitMessageResult> {
  return runCancelableLocalGeneration<GenerateCommitMessageResult>(
    'commit-message',
    worktreePath,
    async (isCanceled) => {
      const options = { ...gitOptions, admissionTier: 'interactive' as const }
      const readRevision = () => getStagedCommitRevision(worktreePath, options)
      let revision: string
      let context: CommitMessageDraftContext | null
      try {
        revision = await readRevision()
        context = await getStagedCommitContext(worktreePath, options)
        // The summary and patch are separate reads and can straddle a stage operation.
        if ((await readRevision()) !== revision) {
          return { success: false, ...textGenerationFailure('stagedChangesChanged') }
        }
      } catch (error) {
        return stagedChangesReadFailure(error)
      }
      if (!context) {
        return { success: false, ...textGenerationFailure('noStagedChanges') }
      }
      if (isCanceled()) {
        return CANCELED_GENERATION_RESULT
      }
      const result = await generate(context, isCanceled)
      if (!result.success) {
        return result
      }
      try {
        const current = await readRevision()
        return current === revision
          ? result
          : { success: false, ...textGenerationFailure('stagedChangesChanged') }
      } catch (error) {
        return stagedChangesReadFailure(error)
      }
    }
  )
}
