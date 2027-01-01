import { agentCopyIdFromLaunchOptions } from '#shared/agent-launch/catalog/agent-copies'
import { checkAgentLaunchModelPreferences } from '#shared/agent-launch/choices/agent-launch-model-preferences'
import type { AgentLaunchParams } from '#shared/rpc-contract/agent-launch/agent-launch-params'
import { readAntigravityListedEfforts } from '../../../agent-session/model-catalog/antigravity-listed-efforts'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { OrchestrationError } from '../../../orchestration/orchestration-error'
import { worktreeCreateRepoSelector } from '../workspaces/worktree-create-args'

/** The CLI leaves an Antigravity effort's check to this host; refuses one its listing does not admit. */
export async function admitLaunchListedEfforts(
  { agent, target, sessionOptions, chatOptions, reuseTerminal }: AgentLaunchParams,
  runtime: OrcaRuntimeService
): Promise<readonly string[] | undefined> {
  const { model, effort } = sessionOptions ?? {}
  if (agent !== 'antigravity' || !model || !effort || reuseTerminal) {
    return undefined
  }
  const listedEfforts = await readAntigravityListedEfforts(
    runtime,
    { agent: agentCopyIdFromLaunchOptions(sessionOptions, chatOptions) ?? agent, model, effort },
    async () =>
      target.kind === 'existing'
        ? { worktree: target.worktree }
        : target.kind === 'create-worktree'
          ? { repo: worktreeCreateRepoSelector(target.create) }
          : {}
  )
  const checked = checkAgentLaunchModelPreferences({ agent, model, effort, listedEfforts })
  if ('refusal' in checked) {
    throw new OrchestrationError(checked.refusal.code, checked.refusal.message)
  }
  return listedEfforts ?? undefined
}
