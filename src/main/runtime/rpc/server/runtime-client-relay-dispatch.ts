import { readTerminalStreamFrameId } from '../../../../shared/terminal/stream/terminal-stream-protocol'
import { RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY } from '../../../../shared/remote-runtime/relay/mobile-desktop-relay-contract'
import type { MobileDesktopRelay } from '../../mobile-desktop-relay/mobile-desktop-relay'
import type { RpcCallerScope } from '../callers/rpc-caller-scope'
import type { RpcRequest, RpcResponse } from '../core'
import type { AuthenticatedMobileSocket } from '../mobile/mobile-socket-wiring'
import type { RpcBinarySender } from '../transports/rpc-binary-sender'
import type { DeviceEntry } from './pairing/device-entry'
import type { RelayedRuntimeClients } from '../../mobile-desktop-relay/relayed-runtime-clients'
import { isRenderedBrowserPageMethod } from '../../mobile-desktop-relay/hosted-browser-page-route'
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

/** Null once the call was answered or relayed: a paired desktop/web client's call that names a
 *  host is relayed after admission or refused, never run here in its place. Otherwise the request
 *  to run here: unchanged, or a call to a page this computer hosts for that WSL host. */
export async function relayRuntimeClientCall(
  deps: RuntimeClientRelayDeps,
  call: {
    request: RpcRequest
    raw: string
    reply: (response: string, method?: string) => void
    sendBinary: RpcBinarySender
    device: DeviceEntry
    callerScope: RpcCallerScope
    authenticatedSocket: AuthenticatedMobileSocket | undefined
  }
): Promise<RpcRequest | null> {
  const { relay } = deps
  const { request, authenticatedSocket: socket, device } = call
  // Before the first await: a Close the client sends while this call is routed is kept for its claim.
  const settled =
    relay && socket && request.executionHost !== undefined
      ? relay.binaryLanes.expect(socket.connectionId, request.binaryChannel)
      : () => {}
  let forwarding: Promise<void> | null = null
  try {
    const admission = await admitRuntimeClientRelay({
      request,
      device,
      callerScope: call.callerScope,
      encrypted: socket !== undefined,
      isOwnWslHost: relay
        ? (environmentId) => relay.runtimeHosts.owns(environmentId, socket?.connectionId)
        : null,
      methodPolicy: deps.methodPolicy
    })
    if (admission.kind === 'run-here') {
      return request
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
      return null
    }
    if (request.method === 'browser.screencast') {
      const refusal = await relay.bringUpHostedPage({
        request,
        environmentId: admission.environmentId,
        audience: 'computer'
      })
      // Its viewer left while the page opened: a stream started now would have no one to end it.
      if (
        socket.ws.readyState !== socket.ws.OPEN ||
        relay.binaryLanes.closedWhileRouting(socket.connectionId, request.binaryChannel)
      ) {
        return null
      }
      if (refusal) {
        call.reply(JSON.stringify(deps.buildError(request.id, refusal.code, refusal.message)))
        return null
      }
    }
    // This computer renders the host's client-placed pages; the host itself can't screencast them.
    // Only calls on the render are served here; the host owns the page's record.
    const hostedHere = isRenderedBrowserPageMethod(request.method)
      ? relay.localRequestFor(request, admission.environmentId)
      : null
    if (hostedHere) {
      return hostedHere
    }
    forwarding = forwardRelayedCall(relay, socket, admission.environmentId, deps, call)
    return null
  } finally {
    // The lane is claimed inside forward, once its link is found.
    if (forwarding) {
      void forwarding.finally(settled)
    } else {
      settled()
    }
  }
}

function forwardRelayedCall(
  relay: MobileDesktopRelay,
  socket: AuthenticatedMobileSocket,
  environmentId: string,
  deps: RuntimeClientRelayDeps,
  call: Parameters<typeof relayRuntimeClientCall>[1]
): Promise<void> {
  const { request, device } = call
  // Listed before the sync the link runs, so the host mints this client's runtime child.
  const browser = call.callerScope.kind === 'runtime-paired' && call.callerScope.browser === true
  const phoneKey = deps.clients.add(environmentId, device.deviceId, browser, socket.connectionId)
  return relay.forward(
    {
      delegatedScope: 'runtime',
      phoneKey,
      connectionId: socket.connectionId,
      deviceId: device.deviceId,
      deviceToken: socket.device.clientId,
      clientCapabilities: () => socket.clientCapabilities,
      connected: () => socket.ws.readyState === socket.ws.OPEN,
      reply: (response, method) => call.reply(response, method ?? 'other'),
      sendBinary: (bytes) => {
        call.sendBinary(bytes, {
          compressible: readTerminalStreamFrameId(bytes) !== null,
          method: 'other'
        })
      }
    },
    environmentId,
    request,
    call.raw
  )
}

/** Per-connection, on status.get: only an encrypted, directly paired desktop/web socket on a
 *  desktop that relays learns it may name a WSL host. Older clients never look for it. */
export function runtimeClientRelayCapabilities(
  device: Pick<DeviceEntry, 'scope' | 'parentDeviceId'>,
  socket: AuthenticatedMobileSocket | undefined,
  relay: MobileDesktopRelay | null
): readonly string[] {
  return device.scope === 'runtime' && device.parentDeviceId === undefined && socket && relay
    ? [RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY]
    : []
}
