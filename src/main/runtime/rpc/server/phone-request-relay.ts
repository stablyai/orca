import { errorMessage } from '../../../../shared/errors/error-message'
import { parseExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { WorktreeRemove } from '../../../../shared/rpc-contract/workspaces/worktree-params'
import { readTerminalStreamFrameId } from '../../../../shared/terminal/stream/terminal-stream-protocol'
import type { MobileDesktopRelay } from '../../mobile-desktop-relay/mobile-desktop-relay'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { RpcRequest } from '../core'
import type { AuthenticatedMobileSocket } from '../mobile/mobile-socket-wiring'
import type { BuildRpcError } from '../responses/rpc-response'
import type { RpcBinarySender } from '../transports/rpc-binary-sender'
import { MOBILE_RPC_METHOD_ROUTES } from './runtime-rpc-mobile-method-routing'

type PhoneRequestRelayDeps = {
  relay: Pick<MobileDesktopRelay, 'forward' | 'localRequestFor'> | null
  runtime: Pick<OrcaRuntimeService, 'ownsRecipeWorkspaceRemoval'>
  buildError: BuildRpcError
}

/** Relay only to configured execution hosts; unreachable targets fail, never run locally. Return null after relay/reply. */
export function relayPhoneRequest(
  { relay, runtime, buildError }: PhoneRequestRelayDeps,
  request: RpcRequest,
  rawMessage: string,
  reply: (response: string, method?: string) => void,
  sendBinary: RpcBinarySender,
  socket: AuthenticatedMobileSocket | undefined
): RpcRequest | null {
  const { executionHost } = request
  if (executionHost === undefined) {
    return request
  }
  const refuse = (code: string, message: string): null => {
    reply(JSON.stringify(buildError(request.id, code, message)))
    return null
  }
  const target = parseExecutionHostId(typeof executionHost === 'string' ? executionHost : null)
  if (target?.kind === 'local' || target?.kind === 'ssh') {
    return request
  }
  if (target?.kind === 'runtime' && request.method === 'worktree.rm') {
    const params = WorktreeRemove.safeParse({
      ...(typeof request.params === 'object' && request.params !== null ? request.params : {}),
      hostId: target.id
    })
    try {
      if (params.success && runtime.ownsRecipeWorkspaceRemoval?.(params.data)) {
        return { ...request, params: params.data }
      }
    } catch (error) {
      // Ambiguous ownership must answer the phone instead of leaving it waiting.
      return refuse('invalid_argument', errorMessage(error))
    }
  }
  // Phone workspace tags cannot choose routing; only this Mac's table does.
  if (target && MOBILE_RPC_METHOD_ROUTES.get(request.method) === 'paired-desktop') {
    return request
  }
  const local = target && relay?.localRequestFor(request, target.environmentId)
  if (local) {
    return local
  }
  if (!target) {
    refuse('invalid_argument', 'Invalid executionHost')
  } else if (!socket) {
    refuse('remote_runtime_unavailable', 'Servers are reachable only over an encrypted pairing')
  } else if (!relay) {
    refuse('remote_runtime_unavailable', 'This computer does not relay to servers')
  } else {
    relay.forward(
      {
        connectionId: socket.connectionId,
        deviceId: socket.device.deviceId,
        deviceToken: socket.device.clientId,
        clientCapabilities: () => socket.clientCapabilities,
        reply: (response, method) => reply(response, method ?? 'other'),
        sendBinary: (bytes) => {
          sendBinary(bytes, {
            compressible: readTerminalStreamFrameId(bytes) !== null,
            method: 'other'
          })
        }
      },
      target.environmentId,
      request,
      rawMessage
    )
  }
  return null
}
