import { callRuntimeAgentDetection } from './runtime-agent-detection-request'
import { readAgentListReply } from './incomplete-agent-lists'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { getConnectionIdFromState } from '@/lib/workspace/ownership/connection-owner-resolution'
import { captureRuntimeEnvironmentRequestRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import type {
  AgentListReply,
  AgentScan
} from '../../../../../shared/rpc-contract/preflight/preflight-params'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'

type ConnectionOwnerState = Parameters<typeof getConnectionIdFromState>[0]

type RuntimeAgentListOwner = {
  getState: () => ConnectionOwnerState
  environmentId: string
  worktreeId?: string | null
  pairingRevision: number | undefined
}

/** Why captured first: a re-pair during the capability wait must not retarget the probe. */
export function captureRuntimeAgentListOwner(
  getState: () => ConnectionOwnerState,
  environmentId: string,
  worktreeId?: string | null
): RuntimeAgentListOwner {
  const pairingRevision = captureRuntimeEnvironmentRequestRevision(environmentId)
  return { getState, environmentId, worktreeId, pairingRevision }
}

type HostCall = <T>(method: string, params: object | undefined) => Promise<T>

function requestAgentList(
  { getState, environmentId, worktreeId, pairingRevision }: RuntimeAgentListOwner,
  request: (
    call: HostCall,
    params: { worktreeId: string } | undefined
  ) => Promise<string[] | AgentScan>
): Promise<TuiAgent[]> {
  const call: HostCall = (method, params) =>
    callRuntimeRpc({ kind: 'environment', environmentId }, method, params, {
      expectedEnvironmentPairingRevision: pairingRevision
    })
  const connectionId = worktreeId ? getConnectionIdFromState(getState(), worktreeId) : null
  return callRuntimeAgentDetection<string[] | AgentScan>(
    environmentId,
    worktreeId,
    (params) => request(call, params),
    typeof connectionId === 'string'
      ? {
          connectionId,
          call: (params) => call<string[]>('preflight.detectRemoteAgents', params)
        }
      : undefined
  ).then(readAgentListReply)
}

/** `skipSilentFolders`: an incomplete list instead of a wait; hosts that predate it always wait. */
export function requestRuntimeAgentList(
  owner: RuntimeAgentListOwner,
  skipSilentFolders: boolean
): Promise<TuiAgent[]> {
  return requestAgentList(owner, (call, params) =>
    call<AgentListReply>(
      'preflight.detectAgents',
      skipSilentFolders ? { ...params, skipSilentFolders } : params
    )
  )
}

export function requestRuntimeAgentRefresh(
  owner: RuntimeAgentListOwner,
  userInitiated: boolean | undefined
): Promise<TuiAgent[]> {
  return requestAgentList(owner, (call, params) =>
    call<AgentScan>('preflight.refreshAgents', {
      ...params,
      ...(userInitiated ? { userInitiated } : {}),
      skipSilentFolders: true
    }).catch((error): Promise<AgentListReply> => {
      if (!(error instanceof RuntimeRpcCallError && error.code === 'method_not_found')) {
        throw error
      }
      // Fallback only for old servers; repeating disconnect/runtime failures just doubles remote work.
      return call('preflight.detectAgents', params)
    })
  )
}
