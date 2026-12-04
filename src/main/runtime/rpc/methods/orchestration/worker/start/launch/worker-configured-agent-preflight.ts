import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import { isTuiAgent } from '../../../../../../../../shared/agent-launch/catalog/tui-agent-config'
import { OrchestrationError } from '../../../../../../orchestration/orchestration-error'
import {
  prepareFederationAttachmentWorkerStart,
  withDefaultWorkerAgent
} from './worker-start-validation'

type WorkerAgentTarget = { repo?: string; worktree?: string }

export async function resolveWorkerConfiguredAgentParams<
  T extends { agent?: string; terminal?: string }
>(
  runtime: OrcaRuntimeService,
  given: T,
  resolveTarget: () => Promise<WorkerAgentTarget>
): Promise<T> {
  // Why here: the OpenCode model probe reads the agent before validation would default it.
  const params = withDefaultWorkerAgent(runtime, given)
  if (!params.agent || isTuiAgent(params.agent)) {
    return params
  }
  const agent = await runtime.resolveOrchestrationAgentLauncherForTarget(
    params.agent,
    await resolveTarget()
  )
  if (!agent) {
    throw new OrchestrationError(
      'agent_unconfigured',
      'A configured single-executable agent alias is required.'
    )
  }
  return { ...params, agent }
}

export async function prepareFederationConfiguredWorkerStart(
  args: Parameters<typeof prepareFederationAttachmentWorkerStart>[0]
) {
  const params = await resolveWorkerConfiguredAgentParams(args.runtime, args.params, async () =>
    args.createsWorktree ? { repo: args.params.repo } : { worktree: args.params.worktree }
  )
  return prepareFederationAttachmentWorkerStart({ ...args, params })
}
