import { checkAgentLaunchModelPreferences } from '#shared/agent-launch/choices/agent-launch-model-preferences'
import type { AgentLaunchParams } from '#shared/rpc-contract/agent-launch/agent-launch-params'
import {
  antigravityUnlistedModelMessage,
  readAntigravityLaunchListing
} from '../../../agent-session/model-catalog/antigravity-listed-efforts'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { OrchestrationError } from '../../../orchestration/orchestration-error'
import { worktreeCreateRepoSelector } from '../workspaces/worktree-create-args'

/** Refuses an Antigravity model or effort the installed CLI does not expose. */
export async function admitLaunchListedEfforts(
  { agent, target, sessionOptions, reuseTerminal }: AgentLaunchParams,
  runtime: OrcaRuntimeService
): Promise<readonly string[] | undefined> {
  const { model, effort } = sessionOptions ?? {}
  if (agent !== 'antigravity' || !model || reuseTerminal) {
    return undefined
  }
  const listing = await readAntigravityLaunchListing(
    runtime,
    { agent, model, ...(effort ? { effort } : {}) },
    async () =>
      target.kind === 'existing'
        ? { worktree: target.worktree }
        : target.kind === 'create-worktree'
          ? { repo: worktreeCreateRepoSelector(target.create) }
          : {}
  )
  if (listing.modelListed === false) {
    throw new OrchestrationError('invalid_argument', antigravityUnlistedModelMessage(model))
  }
  if (!effort) {
    return undefined
  }
  const { listedEfforts } = listing
  const checked = checkAgentLaunchModelPreferences({ agent, model, effort, listedEfforts })
  if ('refusal' in checked) {
    throw new OrchestrationError(checked.refusal.code, checked.refusal.message)
  }
  return listedEfforts ?? undefined
}
