import { isTuiAgent } from '../../../../../../../../shared/agent-launch/catalog/tui-agent-config'
import { isAgentCopyId } from '../../../../../../../../shared/agent-launch/catalog/agent-copies'
import { OrchestrationError } from '../../../../../../orchestration/orchestration-error'
import type { AgentWorkersPart } from '../../../../../../orchestration/workers/agent-workers-part'
import { prepareFederationAttachmentWorkerStart } from './worker-start-validation'

type WorkerAgentTarget = { repo?: string; worktree?: string }

export async function resolveWorkerConfiguredAgentParams<T extends { agent?: string }>(
  workers: Pick<AgentWorkersPart, 'resolveOrchestrationAgentLauncherForTarget'>,
  params: T,
  resolveTarget: () => Promise<WorkerAgentTarget>
): Promise<T> {
  // A copy id is not a command alias: worker launch resolves it against this host's saved copies.
  if (!params.agent || isTuiAgent(params.agent) || isAgentCopyId(params.agent)) {
    return params
  }
  const agent = await workers.resolveOrchestrationAgentLauncherForTarget(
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
  const params = await resolveWorkerConfiguredAgentParams(
    args.runtime.parts.workers,
    args.params,
    async () =>
      args.createsWorktree ? { repo: args.params.repo } : { worktree: args.params.worktree }
  )
  return prepareFederationAttachmentWorkerStart({ ...args, params })
}
