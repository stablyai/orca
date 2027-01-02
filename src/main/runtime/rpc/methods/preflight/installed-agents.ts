import { homedir } from 'node:os'
import type { z } from 'zod'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { AGENT_MODEL_CATALOG_REQUEST_TIMEOUT_MS } from '#shared/agent-session/options/model-catalog/agent-model-catalog-request-timeout'
import type { RuntimeHostPart } from '../../../construction/runtime-host-part'
import type { RuntimeOrchestrationPart } from '../../../orchestration/runtime-orchestration-part'
import type { WorkspaceLookupsPart } from '../../../workspaces/catalog/workspace-lookups-part'
import { parseRoutableExecutionHostId } from '#shared/execution-host/execution-host'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { PreflightAgentDetection } from '#shared/rpc-contract/preflight/preflight-params'
import { getSshHostServerStatus } from '../../../../ssh/host-server/ssh-host-server-status'
import { SshHostNotServedError } from '../../../../providers/ssh-host-not-served-error'
import {
  assertAgentDetectionHostRunning,
  detectAgentsAndCustomCliOnHost,
  detectAgentsOnHost,
  type AgentDetectionHost
} from '../../../../preflight/workspace-agent-detection'
import { getPreflightWslTarget } from '../../../../preflight/preflight-runtime-target'
import { agentCommandOverrideDetectionOptions } from '../../../../preflight/installed-agent-detection'
import { normalizeCustomAcpAgents } from '#shared/acp/custom-acp-agents'
import { normalizeCustomCliAgents } from '#shared/agent-launch/custom-cli-agents'
import { resolveQualifiedAgentDetectionHost } from './preflight-workspace-target'
import { OrchestrationError } from '../../../orchestration/orchestration-error'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import {
  installedStructuredChatAgents,
  structuredAgentChatProgramInstalled
} from '../../../agent-session/launch/structured-agent-availability'
import { WORKSPACE_SELECTOR_NOT_FOUND } from '../../../workspaces/catalog/workspace-selector-candidates'
import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'

type InstalledAgentsRuntime = {
  parts: {
    host: Pick<RuntimeHostPart, 'requireStore'>
    orchestration: Pick<
      RuntimeOrchestrationPart,
      'resolveOrchestrationWorkerServer' | 'callOrchestrationWorkerServer'
    >
    catalog: Pick<
      WorkspaceLookupsPart,
      'resolveAgentDetectionHost' | 'resolveManagedFolderWorkspace' | 'showManagedWorktree'
    >
  }
}

type AgentHostRead =
  | { method: 'preflight.installedAgents' }
  | { method: 'preflight.agentModels'; agent: string }

type ReadOnHost<Method extends AgentHostRead['method']> = (
  host: AgentDetectionHost,
  workspacePath?: string
) => Promise<RpcResultByMethod[Method]>

export async function readOnWorkspaceAgentHost<Method extends AgentHostRead['method']>(
  runtime: InstalledAgentsRuntime,
  params: z.infer<typeof PreflightAgentDetection>,
  read: Extract<AgentHostRead, { method: Method }>,
  onHost: ReadOnHost<Method>
): Promise<RpcResultByMethod[Method]>
export async function readOnWorkspaceAgentHost(
  runtime: InstalledAgentsRuntime,
  params: z.infer<typeof PreflightAgentDetection>,
  read: AgentHostRead,
  onHost: ReadOnHost<AgentHostRead['method']>
): Promise<RpcResultByMethod[AgentHostRead['method']]> {
  let selectedWorktree: Awaited<ReturnType<WorkspaceLookupsPart['showManagedWorktree']>> | undefined
  let selectedFolder:
    | NonNullable<ReturnType<WorkspaceLookupsPart['resolveManagedFolderWorkspace']>>
    | undefined
  if (params.worktreeId) {
    if (parseWorkspaceKey(params.worktreeId)?.type === 'folder') {
      selectedFolder =
        runtime.parts.catalog.resolveManagedFolderWorkspace(
          params.worktreeId,
          params.worktreeHostId
        ) ?? undefined
      if (!selectedFolder) {
        throw new Error(WORKSPACE_SELECTOR_NOT_FOUND)
      }
    }
    const worktree = selectedFolder
      ? { id: params.worktreeId, hostId: selectedFolder.hostId }
      : (selectedWorktree = await runtime.parts.catalog.showManagedWorktree(
          `id:${params.worktreeId}`,
          params.worktreeHostId
        ))
    const host = parseRoutableExecutionHostId(worktree.hostId)
    if (!host || (params.worktreeHostId && params.worktreeHostId !== worktree.hostId)) {
      throw new Error('worktree_execution_host_unresolved')
    }
    let environmentId: string | undefined
    if (host.kind === 'runtime') {
      environmentId = host.environmentId
    } else if (host.kind === 'ssh') {
      const server = getSshHostServerStatus(host.targetId)
      if (server?.kind !== 'managed') {
        throw new SshHostNotServedError(host.targetId)
      }
      environmentId = server.environmentId
    }
    if (environmentId) {
      const server =
        await runtime.parts.orchestration.resolveOrchestrationWorkerServer(environmentId)
      try {
        return await runtime.parts.orchestration.callOrchestrationWorkerServer(
          environmentId,
          read.method,
          // The execution owner must hold this workspace locally; never follow a pairing cycle.
          {
            worktreeId: worktree.id,
            worktreeHostId: 'local',
            ...(read.method === 'preflight.agentModels' ? { agent: read.agent } : {})
          },
          read.method === 'preflight.agentModels'
            ? AGENT_MODEL_CATALOG_REQUEST_TIMEOUT_MS
            : undefined,
          undefined,
          { expectedEnvironmentPairingRevision: server.pairingRevision }
        )
      } catch (error) {
        if (isMethodMissing(error, HOSTS_BEFORE.v1_4_288)) {
          throw new OrchestrationError(
            'incompatible_runtime',
            read.method === 'preflight.agentModels'
              ? 'Update Orca on the workspace host to list its agent models.'
              : 'Update Orca on the workspace host to list its installed agents.'
          )
        }
        if (
          host.kind === 'ssh' &&
          error instanceof OrchestrationError &&
          error.code === 'selector_not_found'
        ) {
          throw new SshHostNotServedError(host.targetId)
        }
        throw error
      }
    }
  }
  const host = await resolveQualifiedAgentDetectionHost(
    runtime,
    params.worktreeId
      ? { ...params, worktreeHostId: selectedFolder?.hostId ?? selectedWorktree?.hostId }
      : params,
    selectedWorktree,
    selectedFolder
  )
  return onHost(host, selectedWorktree?.path ?? selectedFolder?.workspace.folderPath)
}

export function listInstalledWorkspaceAgents(
  runtime: InstalledAgentsRuntime,
  params: z.infer<typeof PreflightAgentDetection>
) {
  return readOnWorkspaceAgentHost(
    runtime,
    params,
    { method: 'preflight.installedAgents' },
    (host, workspacePath) => readInstalledAgentsOnHost(runtime, host, { workspacePath })
  )
}

export async function readInstalledAgentsOnHost(
  runtime: InstalledAgentsRuntime,
  host: AgentDetectionHost,
  options?: { onlyTuiAgent?: TuiAgent; workspacePath?: string }
) {
  const { onlyTuiAgent, workspacePath } = options ?? {}
  await assertAgentDetectionHostRunning(host)
  const settings = runtime.parts.host.requireStore().getSettings()
  const overrides = agentCommandOverrideDetectionOptions(settings.agentCmdOverrides)
  const { agents: terminalAgents, customCliAgents } = onlyTuiAgent
    ? {
        agents: await detectAgentsOnHost(host, { ...overrides, onlyTuiAgent }),
        customCliAgents: []
      }
    : await detectAgentsAndCustomCliOnHost(
        host,
        overrides,
        normalizeCustomCliAgents(settings.customCliAgents)
      )
  const agents = [...terminalAgents]
  const known = new Set(terminalAgents)
  let customAcpAgents: { id: string; name: string }[] = []
  if (
    host.kind === 'local' &&
    !getPreflightWslTarget(host.context) &&
    (!onlyTuiAgent || !known.has(onlyTuiAgent))
  ) {
    const chatAgents = await installedStructuredChatAgents(runtime.parts.host, {
      onlyAgent: onlyTuiAgent,
      skipAgents: known
    })
    for (const agent of chatAgents) {
      if (isTuiAgent(agent)) {
        agents.push(agent)
      }
    }
    if (!onlyTuiAgent) {
      const saved = normalizeCustomAcpAgents(settings.customAcpAgents)
      const cwd = workspacePath || homedir()
      // With a folder to start in, a full path counts only when its file is there.
      const installed = await Promise.all(
        saved.map(({ id }) => structuredAgentChatProgramInstalled(id, runtime.parts.host, cwd))
      )
      customAcpAgents = saved
        .filter((_, index) => installed[index])
        .map(({ id, name }) => ({ id, name }))
    }
  }
  return {
    agents,
    ...(customCliAgents.length > 0 ? { customCliAgents } : {}),
    ...(customAcpAgents.length > 0 ? { customAcpAgents } : {}),
    settings: {
      disabledTuiAgents: settings.disabledTuiAgents,
      defaultTuiAgent: settings.defaultTuiAgent
    }
  }
}
