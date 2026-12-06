import type { z } from 'zod'
import type { MobileDesktopRelay } from '../../mobile-desktop-relay/mobile-desktop-relay'
import type { RpcRequest, RpcResponse } from '../core'
import type { RpcBinarySender } from '../transports/rpc-binary-sender'
import type { AuthenticatedMobileSocket } from '../mobile/mobile-socket-wiring'
import { parseExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { WorktreeRemove } from '../../../../shared/rpc-contract/workspaces/worktree-params'
import { readTerminalStreamFrameId } from '../../../../shared/terminal/stream/terminal-stream-protocol'
import { MOBILE_RPC_METHOD_ROUTES } from './runtime-rpc-mobile-method-routing'

// Relay only to configured execution hosts; unreachable targets fail, never run locally. Return null after relay/reply.
export function relayMobileRequest(
  deps: {
    ownsRecipeWorkspaceRemoval: (params: z.output<typeof WorktreeRemove>) => boolean
    relay: MobileDesktopRelay | null
    buildError: (id: string, code: string, message: string) => RpcResponse
    isProtectedReplyId: (id: string) => boolean
  },
  request: RpcRequest,
  rawMessage: string,
  reply: (response: string) => void,
  sendBinary: RpcBinarySender,
  socket: AuthenticatedMobileSocket | undefined
): RpcRequest | null {
  const { executionHost } = request
  if (executionHost === undefined) {
    return request
  }
  const refuse = (code: string, message: string): null => {
    reply(JSON.stringify(deps.buildError(request.id, code, message)))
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
      if (params.success && deps.ownsRecipeWorkspaceRemoval(params.data)) {
        return { ...request, params: params.data }
      }
    } catch (error) {
      // Ambiguous ownership must answer the phone instead of leaving it waiting.
      return refuse('invalid_argument', error instanceof Error ? error.message : String(error))
    }
  }
  // Phone workspace tags cannot choose routing; only this Mac's table does.
  if (target && MOBILE_RPC_METHOD_ROUTES.get(request.method) === 'paired-desktop') {
    return request
  }
  const local = target && deps.relay?.localRequestFor(request, target.environmentId)
  if (local) {
    return local
  }
  if (!target) {
    refuse('invalid_argument', 'Invalid executionHost')
  } else if (!socket) {
    refuse('remote_runtime_unavailable', 'Servers are reachable only over an encrypted pairing')
  } else if (!deps.relay) {
    refuse('remote_runtime_unavailable', 'This computer does not relay to servers')
  } else {
    deps.relay.forward(
      {
        connectionId: socket.connectionId,
        deviceId: socket.device.deviceId,
        deviceToken: socket.device.clientId,
        clientCapabilities: () => socket.clientCapabilities,
        isProtectedReplyId: deps.isProtectedReplyId,
        reply,
        sendBinary: (bytes) => {
          sendBinary(bytes, { compressible: readTerminalStreamFrameId(bytes) !== null })
        }
      },
      target.environmentId,
      request,
      rawMessage
    )
  }
  return null
}
