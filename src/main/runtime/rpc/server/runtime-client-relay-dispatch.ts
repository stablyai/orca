import { readTerminalStreamFrameId } from '../../../../shared/terminal/stream/terminal-stream-protocol'
import { RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY } from '../../../../shared/remote-runtime/relay/mobile-desktop-relay-contract'
import type { MobileDesktopRelay } from '../../mobile-desktop-relay/mobile-desktop-relay'
import type { RpcCallerScope } from '../callers/rpc-caller-scope'
import type { RpcRequest, RpcResponse } from '../core'
import type { AuthenticatedMobileSocket } from '../mobile/mobile-socket-wiring'
import type { RpcBinarySender } from '../transports/rpc-binary-sender'
import type { DeviceEntry } from './pairing/device-entry'
import type { RelayedRuntimeClients } from '../../mobile-desktop-relay/relayed-runtime-clients'
import {
  admitRuntimeClientRelay,
  type RuntimeClientRelayAdmissionInput
} from './runtime-client-relay-admission'

export type RuntimeClientRelayDeps = {
  relay: MobileDesktopRelay | null
  clients: RelayedRuntimeClients
  methodPolicy: RuntimeClientRelayAdmissionInput['methodPolicy']
  buildError: (id: string, code: string, message: string) => RpcResponse
}

/** True once the call was answered or relayed: a paired desktop/web client's call that names a
 *  host is either relayed after admission or refused, never run here in its place. */
export async function relayRuntimeClientCall(
  deps: RuntimeClientRelayDeps,
  call: {
    request: RpcRequest
    raw: string
    reply: (response: string) => void
    sendBinary: RpcBinarySender
    device: DeviceEntry
    callerScope: RpcCallerScope
    authenticatedSocket: AuthenticatedMobileSocket | undefined
  }
): Promise<boolean> {
  const { relay } = deps
  const { request, authenticatedSocket: socket, device } = call
  const admission = await admitRuntimeClientRelay({
    request,
    device,
    callerScope: call.callerScope,
    encrypted: socket !== undefined,
    isOwnWslHost: relay?.runtimeHosts.relaysRuntimeClients
      ? (environmentId) => relay.runtimeHosts.owns(environmentId, socket?.connectionId)
      : null,
    methodPolicy: deps.methodPolicy
  })
  if (admission.kind === 'run-here') {
    return false
  }
  if (admission.kind === 'refused' || !relay || !socket) {
    const refusal =
      admission.kind === 'refused'
        ? admission
        : {
            code: 'remote_runtime_unavailable',
            message: 'This computer does not relay'
          }
    call.reply(JSON.stringify(deps.buildError(request.id, refusal.code, refusal.message)))
    return true
  }
  // Listed before the sync the link runs, so the host mints this client's runtime child.
  const browser = call.callerScope.kind === 'runtime-paired' && call.callerScope.browser === true
  const { environmentId } = admission
  const phoneKey = deps.clients.add(environmentId, device.deviceId, browser, socket.connectionId)
  void relay.forward(
    {
      delegatedScope: 'runtime',
      phoneKey,
      connectionId: socket.connectionId,
      deviceId: device.deviceId,
      deviceToken: socket.device.clientId,
      clientCapabilities: () => socket.clientCapabilities,
      reply: call.reply,
      sendBinary: (bytes) => {
        call.sendBinary(bytes, {
          compressible: readTerminalStreamFrameId(bytes) !== null
        })
      }
    },
    admission.environmentId,
    request,
    call.raw
  )
  return true
}

/** Per-connection, on status.get: only an encrypted, directly paired desktop/web socket on a
 *  desktop that relays to its own WSL hosts learns it may name one. Older clients never look for it. */
export function runtimeClientRelayCapabilities(
  device: Pick<DeviceEntry, 'scope' | 'parentDeviceId'>,
  socket: AuthenticatedMobileSocket | undefined,
  relay: MobileDesktopRelay | null
): readonly string[] {
  return device.scope === 'runtime' &&
    device.parentDeviceId === undefined &&
    socket &&
    relay?.runtimeHosts.relaysRuntimeClients
    ? [RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY]
    : []
}
