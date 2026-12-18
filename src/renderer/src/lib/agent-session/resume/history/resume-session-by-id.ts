import type { AgentProviderSessionMetadata } from '../../../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { toRuntimeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { getPairedWebClientEnvironmentId } from '@/app-shell/platform/paired-web-client-host'
import { agentLaunchRecoveryMessage } from '@/lib/agent-session/launch/failure/agent-launch-failure'
import { resolveOwner } from '@/lib/workspace/ownership/resolve-owner'
import { agentResumeHostAuthorityCapability } from '@/runtime/hosted-terminals/creation/agent-launch/agent-resume-host-authority-capability'
import { createWebRuntimeSessionTerminalOnHost } from '@/runtime/hosted-terminals/creation/web-runtime-terminal-creation'
import { structuredAgentSessionHostSupports } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-support'
import { runtimeRpcTargetForAuthorityKey } from '@/runtime/rpc/targets/runtime-client-target'
import { toRuntimeWorktreeSelector } from '@/runtime/rpc/targets/runtime-worktree-selector'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { useAppStore } from '@/store/index'
import type { WorkspaceOwnerState } from '@/lib/workspace/ownership/worktree-runtime-owner-state'

export function sessionClaimHost(
  state: WorkspaceOwnerState,
  workspaceId: string,
  hostId?: ExecutionHostId
) {
  const match = resolveOwner(state, { workspaceId, hostId })
  if (match.kind !== 'resolved' || match.owner.at !== 'local') {
    return null
  }
  if (match.owner.endpoint.kind === 'environment') {
    return toRuntimeExecutionHostId(match.owner.endpoint.environmentId)
  }
  if (isPairedWebClientWindow()) {
    const paired = getPairedWebClientEnvironmentId(state)
    return paired ? toRuntimeExecutionHostId(paired) : null
  }
  return 'local'
}

export function supportsDoubaoSessionResume(host: ExecutionHostId) {
  const target = runtimeRpcTargetForAuthorityKey(host)
  const capability = agentResumeHostAuthorityCapability('doubao')
  return target && capability
    ? structuredAgentSessionHostSupports(target, capability)
    : Promise.resolve(false)
}

export async function resumeDoubaoSessionById(
  worktreeId: string,
  executionHostId: ExecutionHostId | undefined,
  host: ExecutionHostId,
  providerSession: AgentProviderSessionMetadata
): Promise<void> {
  const target = runtimeRpcTargetForAuthorityKey(host)
  if (!target || sessionClaimHost(useAppStore.getState(), worktreeId, executionHostId) !== host) {
    throw new Error(agentLaunchRecoveryMessage('refreshProjects'))
  }
  if (target.kind === 'local') {
    try {
      await callRuntimeRpc(target, 'terminal.ensureAgentSession', {
        kind: 'explicit',
        worktree: toRuntimeWorktreeSelector(worktreeId),
        agent: 'doubao',
        providerSession,
        presentation: 'focused'
      })
    } catch (error) {
      if (
        (error instanceof RuntimeRpcCallError &&
          (error.code === 'agent_session_legacy_required' || error.code === 'method_not_found')) ||
        (error instanceof Error && error.message === 'agent_session_legacy_required')
      ) {
        throw new Error(agentLaunchRecoveryMessage('updateServer'), { cause: error })
      }
      throw error
    }
    return
  }
  const result = await createWebRuntimeSessionTerminalOnHost(
    {
      worktreeId,
      environmentId: target.environmentId,
      agentSessionKind: 'resume',
      launchAgent: 'doubao',
      providerSession,
      legacyAgentLaunch: async () => {
        throw new Error(agentLaunchRecoveryMessage('updateServer'))
      },
      activate: true
    },
    { notifyFailure: false, userAct: true }
  )
  if (result.status === 'failed') {
    throw new Error(result.message)
  }
}
