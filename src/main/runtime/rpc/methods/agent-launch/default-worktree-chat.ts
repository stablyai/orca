import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import {
  installedAgentRefusal,
  isTuiAgentEnabled
} from '#shared/agent-launch/catalog/tui-agent-selection'
import { isRepoOnCatalogHost, LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type {
  AgentLaunchParams,
  AgentLaunchReplayParams
} from '#shared/rpc-contract/agent-launch/agent-launch-params'
import { AgentLaunchSurfaceUnavailableError } from '../../../../agent-launch/agent-launch-surface-refusal'
import { resolveLocalWorkspaceRuntime } from '../../../../workspaces/execution-host/local-project-runtime-resolution'
import { structuredAgentCreateSupportAt } from '../../../agent-session/launch/structured-agent-create-support-at'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { OrchestrationError } from '../../../orchestration/orchestration-error'
import { readInstalledAgentsOnHost } from '../preflight/installed-agents'
import { worktreeCreateRepoSelector } from '../workspaces/worktree-create-args'

export async function resolveDefaultWorktreeChat(
  request: Extract<AgentLaunchReplayParams, { agent: 'default' }>,
  runtime: OrcaRuntimeService
): Promise<AgentLaunchParams & { operationId: string }> {
  const { create } = request.target
  const repo = await runtime.showRepo(worktreeCreateRepoSelector(create))
  const { host, chatHost } = runtime.parts
  const store = host.requireStore()
  const projectRuntime = resolveLocalWorkspaceRuntime(store, repo, repo.path)
  if (
    !isRepoOnCatalogHost(repo) ||
    projectRuntime?.status !== 'resolved' ||
    projectRuntime.runtime.kind === 'wsl'
  ) {
    throw new AgentLaunchSurfaceUnavailableError(
      'Orca cannot verify the default agent for this project. Connect to its execution host or pass --agent <id>.'
    )
  }
  const { defaultTuiAgent: agent, disabledTuiAgents } = store.getSettings()
  if (!isTuiAgent(agent) || !isTuiAgentEnabled(agent, disabledTuiAgents)) {
    throw new OrchestrationError(
      'agent_unconfigured',
      'Choose an enabled default agent on the execution host or pass --agent <id> with --surface chat.'
    )
  }
  const detectionHost = { kind: 'local' as const, context: { projectRuntime } }
  const { agents, settings } = await readInstalledAgentsOnHost(runtime, detectionHost, agent)
  const refusal = installedAgentRefusal(agent, agents, settings.disabledTuiAgents)
  if (refusal) {
    throw new OrchestrationError(
      refusal.code,
      `${refusal.message} Pass --agent <id>.`,
      refusal.data
    )
  }
  const support = await structuredAgentCreateSupportAt({
    agent,
    runtime: host,
    location: chatHost.structuredSessionLocations.ofRepo(repo),
    workspacePath: async () => repo.path,
    accountHome: () => chatHost.resolveStructuredAgentAccountHome(agent, 'read'),
    requireInstalledChatProgram: true,
    requireRunnableCommand: true
  })
  if (!support.supported) {
    throw new AgentLaunchSurfaceUnavailableError(
      `The default agent ${agent} cannot open a chat here. Pass --agent <id> to choose another agent.`
    )
  }
  // Keep the checked repo and host even if the original name or path changes during preflight.
  return {
    ...request,
    agent,
    target: {
      ...request.target,
      create: { ...create, repo: `id:${repo.id}`, repoHostId: LOCAL_EXECUTION_HOST_ID }
    }
  }
}
