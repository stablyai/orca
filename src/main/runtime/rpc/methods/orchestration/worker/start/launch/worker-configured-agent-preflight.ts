import { customAcpLaunchSpecFor } from '../../../../../../../acp/launch/custom-acp-launch-registry'
import { isTuiAgent } from '../../../../../../../../shared/agent-launch/catalog/tui-agent-config'
import { OrchestrationError } from '../../../../../../orchestration/orchestration-error'
import type { AgentWorkersPart } from '../../../../../../orchestration/workers/agent-workers-part'
import { prepareFederationAttachmentWorkerStart } from './worker-start-validation'

type WorkerAgentTarget = { repo?: string; worktree?: string }

export async function resolveWorkerConfiguredAgentParams<T extends { agent?: string }>(
  workers: Pick<AgentWorkersPart, 'resolveOrchestrationAgentLauncherForTarget'>,
  params: T,
  resolveTarget: () => Promise<WorkerAgentTarget>,
  options?: { customAcp: 'start' | 'recorded' }
): Promise<T> {
  if (!params.agent || isTuiAgent(params.agent)) {
    return params
  }
  // A reopened chat or retried custom ACP worker names its provider, even if a new executable alias shadows it.
  const agent =
    options?.customAcp === 'recorded'
      ? undefined
      : await workers.resolveOrchestrationAgentLauncherForTarget(
          params.agent,
          await resolveTarget()
        )
  if (!agent && options?.customAcp && customAcpLaunchSpecFor(params.agent)) {
    return params
  }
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
