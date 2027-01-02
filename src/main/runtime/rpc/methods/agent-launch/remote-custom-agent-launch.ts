import { normalizeCustomAcpAgents } from '#shared/acp/custom-acp-agents'
import { normalizeCustomCliAgents } from '#shared/agent-launch/custom-cli-agents'
import {
  AgentSessionRefusalError,
  agentSessionRefusalFromReference
} from '#shared/agent-session/failures/agent-session-wire-refusals'
import { readAgentSessionErrorRefusal } from '#shared/agent-session/failures/agent-session-write-failure'
import { parseRoutableExecutionHostId } from '#shared/execution-host/execution-host'
import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import type { CustomAcpAgentLaunchParams } from '#shared/rpc-contract/agent-launch/custom-acp-agent-launch-params'
import {
  CustomAgentList,
  type CustomAgentListParams
} from '#shared/rpc-contract/agent-launch/custom-agent-list-params'
import type { CustomCliAgentLaunchParams } from '#shared/rpc-contract/agent-launch/custom-cli-agent-launch-params'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { ephemeralSetupTerminalSelectorId } from '#shared/workspace-setup/ephemeral-setup-terminal-worktree-id'
import { isFloatingWorkspaceSelector } from '#shared/workspace/identity/floating-workspace-worktree'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { SshHostNotServedError } from '../../../../providers/ssh-host-not-served-error'
import {
  getSshHostServerStatus,
  isSshHostKeptForBridgedTerminals
} from '../../../../ssh/host-server/ssh-host-server-status'
import { OrchestrationError } from '../../../orchestration/orchestration-error'
import type { WorkspaceLookupsPart } from '../../../workspaces/catalog/workspace-lookups-part'
import { isWorkspaceSelectorNotFound } from '../../../workspaces/catalog/workspace-selector-candidates'
import { defineMethod, notShared, type RpcContext } from '../../core'

// Leave headroom below the CLI's 60s reply limit while exceeding custom CLI's 45s host budget.
const CUSTOM_AGENT_LAUNCH_REMOTE_TIMEOUT_MS = 50_000
const CUSTOM_AGENT_LIST_REMOTE_TIMEOUT_MS = 15_000

type CustomAgentLaunchCall =
  | { method: 'customAcpAgent.launch'; params: CustomAcpAgentLaunchParams }
  | { method: 'customCliAgent.launch'; params: CustomCliAgentLaunchParams }

type RemoteCustomAgentHost = {
  environmentId: string
  host: Exclude<NonNullable<ReturnType<typeof parseRoutableExecutionHostId>>, { kind: 'local' }>
  pairingRevision?: number
  remoteWorktree: string
}

async function resolveRemoteCustomAgentHost(
  context: RpcContext,
  worktreeSelector: string
): Promise<RemoteCustomAgentHost | null> {
  // Paired callers already target their own execution host; never follow a forwarding cycle.
  if (
    context.clientKind !== undefined ||
    context.caller?.kind === 'paired-device' ||
    isFloatingWorkspaceSelector(worktreeSelector) ||
    ephemeralSetupTerminalSelectorId(worktreeSelector) !== null
  ) {
    return null
  }
  let worktree: Awaited<ReturnType<WorkspaceLookupsPart['showManagedWorktree']>>
  try {
    worktree = await context.runtime.parts.catalog.showManagedWorktree(
      worktreeSelector,
      undefined,
      { matchFolders: true }
    )
  } catch (error) {
    if (isWorkspaceSelectorNotFound(error)) {
      return null
    }
    throw error
  }
  if (worktree.hostId === undefined) {
    return null
  }
  const host = parseRoutableExecutionHostId(worktree.hostId)
  if (!host) {
    throw new Error('worktree_execution_host_unresolved')
  }
  if (host.kind === 'local') {
    return null
  }
  let environmentId: string
  if (host.kind === 'runtime') {
    environmentId = host.environmentId
  } else {
    const sshServer = getSshHostServerStatus(host.targetId)
    if (sshServer?.kind === 'managed') {
      environmentId = sshServer.environmentId
    } else if (isSshHostKeptForBridgedTerminals(sshServer)) {
      return null
    } else {
      throw new SshHostNotServedError(host.targetId)
    }
  }
  const server =
    await context.runtime.parts.orchestration.resolveOrchestrationWorkerServer(environmentId)
  if (server.sharedHost) {
    throw new OrchestrationError('forbidden', 'Custom agents cannot be launched on a shared host.')
  }
  const remoteWorktree =
    parseWorkspaceKey(worktree.id)?.type === 'folder' ? worktree.id : `id:${worktree.id}`
  return {
    environmentId,
    host,
    pairingRevision: server.pairingRevision,
    remoteWorktree
  }
}

async function listCustomAgentsForWorkspace(
  params: CustomAgentListParams,
  context: RpcContext
): Promise<RpcResultByMethod['customAgent.list']> {
  const remote = params.worktree
    ? await resolveRemoteCustomAgentHost(context, params.worktree)
    : null
  const settings = remote
    ? (
        await context.runtime.parts.orchestration.callOrchestrationWorkerServer(
          remote.environmentId,
          'settings.get',
          null,
          CUSTOM_AGENT_LIST_REMOTE_TIMEOUT_MS,
          undefined,
          {
            expectedEnvironmentPairingRevision: remote.pairingRevision,
            ...(context.signal ? { signal: context.signal } : {})
          }
        )
      ).settings
    : context.runtime.parts.host.requireStore().getSettings()
  return {
    customAcpAgents: normalizeCustomAcpAgents(settings.customAcpAgents).map(({ id, name }) => ({
      id,
      name
    })),
    customCliAgents: normalizeCustomCliAgents(settings.customCliAgents).map(({ id, name }) => ({
      id,
      name
    })),
    remote: remote !== null
  }
}

export const CUSTOM_AGENT_LIST_METHODS = [
  defineMethod({
    name: 'customAgent.list',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: CustomAgentList,
    handler: (params, context): Promise<RpcResultByMethod['customAgent.list']> =>
      listCustomAgentsForWorkspace(params, context)
  })
]

/** Forward a local custom-agent launch targeting a paired or managed-SSH workspace to its owner. */
export async function forwardCustomAgentLaunchIfRemote<
  Method extends CustomAgentLaunchCall['method']
>(
  context: RpcContext,
  method: Method,
  params: Extract<CustomAgentLaunchCall, { method: Method }>['params']
): Promise<RpcResultByMethod[Method] | null>
export async function forwardCustomAgentLaunchIfRemote(
  context: RpcContext,
  method: CustomAgentLaunchCall['method'],
  params: CustomAcpAgentLaunchParams | CustomCliAgentLaunchParams
): Promise<
  RpcResultByMethod['customAcpAgent.launch'] | RpcResultByMethod['customCliAgent.launch'] | null
> {
  const remote = await resolveRemoteCustomAgentHost(context, params.worktree)
  if (!remote) {
    return null
  }
  const internal = {
    expectedEnvironmentPairingRevision: remote.pairingRevision,
    ...(context.signal ? { signal: context.signal } : {})
  }
  try {
    if (method === 'customAcpAgent.launch') {
      return await context.runtime.parts.orchestration.callOrchestrationWorkerServer(
        remote.environmentId,
        'customAcpAgent.launch',
        { ...params, worktree: remote.remoteWorktree },
        CUSTOM_AGENT_LAUNCH_REMOTE_TIMEOUT_MS,
        undefined,
        internal
      )
    }
    return await context.runtime.parts.orchestration.callOrchestrationWorkerServer(
      remote.environmentId,
      'customCliAgent.launch',
      { ...params, worktree: remote.remoteWorktree },
      CUSTOM_AGENT_LAUNCH_REMOTE_TIMEOUT_MS,
      undefined,
      internal
    )
  } catch (error) {
    if (isMethodMissing(error, HOSTS_BEFORE.v1_4_330)) {
      throw new OrchestrationError(
        'incompatible_runtime',
        method === 'customAcpAgent.launch'
          ? 'Update Orca on the workspace host to launch custom ACP agents from the CLI.'
          : 'Update Orca on the workspace host to launch custom CLI agents from the CLI.'
      )
    }
    if (
      remote.host.kind === 'ssh' &&
      error instanceof OrchestrationError &&
      error.code === 'selector_not_found'
    ) {
      throw new SshHostNotServedError(remote.host.targetId)
    }
    const refusal = readAgentSessionErrorRefusal(error)
    if (refusal) {
      throw new AgentSessionRefusalError(agentSessionRefusalFromReference(refusal, refusal.code))
    }
    throw error
  }
}
