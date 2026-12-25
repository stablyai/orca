import type { GenerationArgument } from '../../../shared/source-control/ai/generation/generation-argument'
import type { CommitMessagePlan } from '../../../shared/source-control/ai/generation/commit-message-plan'
import type { AgentGenerationFailureOutput } from './agent-failure-output'

/** Older Cursor builds reject --trust before reading the prompt. */
export function cursorUnsupportedTrustRetryPlan(
  plan: CommitMessagePlan<GenerationArgument>,
  failure: AgentGenerationFailureOutput | undefined
): CommitMessagePlan<GenerationArgument> | null {
  if (
    failure?.exitCode !== 1 ||
    failure.stdout.trim() ||
    failure.stderr.trim() !== "error: unknown option '--trust'"
  ) {
    return null
  }
  const trust = plan.args.indexOf('--trust')
  // A second occurrence belongs to the user's recipe or launcher.
  if (trust === -1 || trust !== plan.args.lastIndexOf('--trust')) {
    return null
  }
  return { ...plan, args: plan.args.filter((_, index) => index !== trust) }
}
