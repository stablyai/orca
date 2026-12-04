import type { GenerationArgument } from '../../../shared/source-control/ai/generation/generation-argument'
import { stripAnsiControlSequences } from '../../../shared/source-control/ai/generation/commit-message-agent-output'
import type { CommitMessagePlan } from '../../../shared/source-control/ai/generation/commit-message-plan'
import type { AgentGenerationFailureOutput } from './agent-failure-output'

const UNKNOWN_TRUST_FLAG = /unknown option:?\s+['"]?--trust\b/i

/** Cursor CLIs before 2026.01 reject --trust; rerun once without it so both versions still name a workspace. */
export function cursorUnknownTrustRetryPlan<T extends GenerationArgument>(
  plan: CommitMessagePlan<T>,
  failure: AgentGenerationFailureOutput | undefined
): CommitMessagePlan<T> | null {
  // The rejection exits before reading the prompt, so the retry cannot repeat work.
  if (!failure?.exitCode || !UNKNOWN_TRUST_FLAG.test(stripAnsiControlSequences(failure.stderr))) {
    return null
  }
  // Only Orca's own flag goes; a literal task argument that spells --trust stays.
  const args = plan.args.filter(
    (argument) => typeof argument !== 'string' || argument !== '--trust'
  )
  return args.length === plan.args.length ? null : { ...plan, args }
}
