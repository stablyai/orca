import type { WebSocket } from 'ws'
import { routeOwnerDeviceViewRequest } from '../../../bots/team-share/teammate-peer-view-request'
import type { RuntimeBotsPart } from '../../agent-session/runtime-bots-part'
import type { RuntimeHostPart } from '../../construction/runtime-host-part'
import type { RuntimeWorkspacesPart } from '../../workspaces/runtime-workspaces-part'
import type { RpcRequest } from '../core'
import type { RpcDispatcher } from '../dispatcher'
import type { AuthenticatedMobileSocket } from '../mobile/mobile-socket-wiring'
import { successResponse, type BuildRpcError } from '../responses/rpc-response'
import type { RpcBinarySender } from '../transports/rpc-binary-sender'
import type { WebSocketTransport } from '../transports/websocket/ws-transport'
import type { DeviceRequests } from './device-requests'
import type { PairedDeviceContexts } from './paired-device-contexts'
import type { PairedServerRelay } from './paired-server-relay'
import type { AccountPhoneSessions } from './pairing/account-phone-sessions'
import { callerScopeOf, devicePrincipalOf } from './pairing/device-principal'
import type { HostPairingIdentity } from './pairing/host-pairing-identity'
import { relayPhoneRequest } from './phone-request-relay'
import {
  relayRuntimeClientCall,
  runtimeClientRelayCapabilities
} from './runtime-client-relay-dispatch'
import { MOBILE_RPC_METHOD_ALLOWLIST } from './runtime-rpc-mobile-method-allowlist'
import { isUntaggedTrackerCall, withDefaultScopeServer } from './runtime-rpc-mobile-tracker-methods'
import type { RuntimeRpcStagedReplies } from './runtime-rpc-staged-replies'
import type { ShareDeviceRequests } from './share-device-requests'
import type { WebSocketDispatchAborts } from './web-socket-dispatch-aborts'

type WebSocketRequestsHost = {
  identity: Pick<HostPairingIdentity, 'deviceRegistry'>
  accountPhones: Pick<AccountPhoneSessions, 'refuses'>
  stagedReplies: Pick<RuntimeRpcStagedReplies, 'admit'>
  dispatchAborts?: Pick<WebSocketDispatchAborts, 'abortRequest'>
  serverRelay: Pick<PairedServerRelay, 'relay' | 'hostCatalog' | 'runtimeClients'>
  shareRequests: Pick<ShareDeviceRequests, 'dispatch'>
  deviceRequests: Pick<DeviceRequests, 'dispatch'>
  pairedDeviceContexts: Pick<PairedDeviceContexts, 'contextFor'>
  dispatcher: Pick<RpcDispatcher, 'ensureMethodLoaded'>
  runtime: {
    parts: {
      bots: Pick<RuntimeBotsPart, 'records'>
      host: Pick<RuntimeHostPart, 'getClientDefaultScopeHost' | 'getRuntimeId'>
    }
  }
  workspaces: Pick<RuntimeWorkspacesPart, 'ownsRecipeWorkspaceRemoval'>
  buildError: BuildRpcError
}

/** Every message a paired client sends: who it is, whether it may ask, and where the call runs. */
export class WebSocketRequests {
  constructor(private readonly host: WebSocketRequestsHost) {}

  // Why: WebSocket dispatch is streaming (multiple responses) and auths via per-device tokens, not the shared token.
  async handle(
    rawMessage: string,
    reply: (response: string, method?: string) => void,
    sendBinary: RpcBinarySender,
    wsTransport?: WebSocketTransport,
    ws?: WebSocket,
    authenticatedDeviceToken?: string | null,
    authenticatedSocket?: AuthenticatedMobileSocket
  ): Promise<void> {
    let request: RpcRequest
    try {
      request = JSON.parse(rawMessage) as RpcRequest
    } catch {
      reply(JSON.stringify(this.host.buildError('unknown', 'bad_request', 'Invalid JSON request')))
      return
    }

    if (typeof request.id !== 'string' || request.id.length === 0) {
      reply(JSON.stringify(this.host.buildError('unknown', 'bad_request', 'Missing request id')))
      return
    }
    if (typeof request.method !== 'string' || request.method.length === 0) {
      reply(JSON.stringify(this.host.buildError(request.id, 'bad_request', 'Missing RPC method')))
      return
    }

    const requestToken =
      typeof (request as Record<string, unknown>).deviceToken === 'string'
        ? ((request as Record<string, unknown>).deviceToken as string)
        : null
    // Why: a keyed socket proved no token, so any request token is a mismatch.
    const boundToken = authenticatedSocket
      ? (authenticatedSocket.device.deviceToken ?? null)
      : authenticatedDeviceToken
    if (requestToken && (authenticatedSocket || boundToken) && requestToken !== boundToken) {
      reply(
        JSON.stringify(this.host.buildError(request.id, 'unauthorized', 'Device token mismatch'))
      )
      return
    }
    const share = authenticatedSocket?.device.botShare
    if (authenticatedSocket && share) {
      await this.host.shareRequests.dispatch(
        request,
        rawMessage,
        reply,
        sendBinary,
        ws,
        authenticatedSocket,
        share
      )
      return
    }
    // E2EE already proves channel identity; request fields cannot substitute credentials.
    const token = boundToken ?? requestToken
    if (!token && !authenticatedSocket) {
      reply(
        JSON.stringify(this.host.buildError(request.id, 'unauthorized', 'Missing device token'))
      )
      return
    }
    // Recheck device/credential revision per request so revocation refuses immediately, before socket close.
    const device = authenticatedSocket
      ? this.host.identity.deviceRegistry?.resolveAuthenticatedPrincipal(authenticatedSocket.device)
      : this.host.identity.deviceRegistry?.validateToken(token ?? '')
    if (!device) {
      reply(
        JSON.stringify(this.host.buildError(request.id, 'unauthorized', 'Invalid device token'))
      )
      return
    }
    if (this.host.accountPhones.refuses(device.accountPhone, request.method)) {
      return reply(
        JSON.stringify(this.host.buildError(request.id, 'phone_pass_required', 'No pass'))
      )
    }
    if (this.handleRpcCancel(request, ws, reply)) {
      return
    }
    const principal = devicePrincipalOf(device, token ?? authenticatedSocket?.device.deviceToken)
    // The owner's own device naming a teammate's workspace acts there as his window's view does.
    const route = routeOwnerDeviceViewRequest(
      request,
      { deviceId: device.deviceId, view: authenticatedSocket?.device.teammateView },
      this.host.runtime.parts.bots.records.list()
    )
    if (route.kind === 'refused') {
      reply(
        JSON.stringify(this.host.buildError(request.id, 'forbidden', 'unknown_tab_list_person'))
      )
      return
    }
    if (route.kind === 'quiet') {
      return
    }
    const viewed = route.kind === 'view' ? route : null
    // Part reads are answered here; `rpc.callInParts` continues as the wrapped request with `raw` as its text.
    const admitted = this.host.stagedReplies.admit(
      viewed?.request ?? request,
      rawMessage,
      viewed?.deviceId ?? device.deviceId,
      reply
    )
    if (!admitted) {
      return
    }
    if (viewed) {
      await this.host.deviceRequests.dispatch(
        admitted.request,
        reply,
        sendBinary,
        ws,
        authenticatedSocket,
        {
          deviceId: viewed.deviceId,
          parentDeviceId: device.parentDeviceId,
          scope: device.scope,
          principal,
          callerScope: viewed.callerScope,
          view: viewed.view,
          stager: admitted.stager
        }
      )
      return
    }
    request = admitted.request
    const raw = admitted.rawMessage
    // Use authenticated scope for dispatcher permissions, never request scope.
    const transport = authenticatedSocket?.transport
    const callerScope = callerScopeOf(
      device,
      transport?.transport === 'direct' && transport.hasUpgradeOrigin === true
    )

    // Relay bypasses local dispatcher checks; admit only mobile-allowlisted methods.
    if (device.scope === 'mobile' && MOBILE_RPC_METHOD_ALLOWLIST.has(request.method)) {
      // Forward desktop-negotiated capabilities to phone server sockets.
      if (authenticatedSocket && request.method === 'runtime.clientCapabilities.update') {
        this.host.serverRelay.relay?.forwardClientCapabilities(
          authenticatedSocket.connectionId,
          raw
        )
      }
      // A phone relayed in from another desktop already got that desktop's default host.
      if (isUntaggedTrackerCall(request) && authenticatedSocket && !device.parentDeviceId) {
        request = await withDefaultScopeServer(
          request,
          this.host.runtime.parts.host,
          this.host.serverRelay.hostCatalog
        )
      }
      const localRequest = relayPhoneRequest(
        {
          relay: this.host.serverRelay.relay,
          workspaces: this.host.workspaces,
          buildError: this.host.buildError
        },
        request,
        raw,
        reply,
        sendBinary,
        authenticatedSocket
      )
      if (!localRequest) {
        return
      }
      request = localRequest
    } else if (device.scope === 'runtime' && request.executionHost !== undefined) {
      const runHere = await relayRuntimeClientCall(
        {
          relay: this.host.serverRelay.relay,
          clients: this.host.serverRelay.runtimeClients,
          methodPolicy: (method) =>
            this.host.dispatcher.ensureMethodLoaded(method).catch(() => null),
          buildError: this.host.buildError
        },
        { request, raw, reply, sendBinary, device, callerScope, authenticatedSocket }
      )
      if (!runHere) {
        return
      }
      request = runHere
    }

    // Why: bind the device to this socket so ws.on('close') knows which client disconnected.
    if (wsTransport && ws) {
      wsTransport.setClientId(ws, principal.deviceId)
    }
    await this.host.deviceRequests.dispatch(
      request,
      reply,
      sendBinary,
      ws,
      authenticatedSocket,
      {
        deviceId: device.deviceId,
        parentDeviceId: device.parentDeviceId,
        scope: device.scope,
        principal,
        callerScope,
        stager: admitted.stager,
        connectionCapabilities: runtimeClientRelayCapabilities(
          device,
          authenticatedSocket,
          this.host.serverRelay.relay
        )
      },
      this.host.pairedDeviceContexts.contextFor(device, authenticatedSocket, ws)
    )
  }

  private handleRpcCancel(
    request: RpcRequest,
    ws: WebSocket | undefined,
    reply: (response: string, method?: string) => void
  ): boolean {
    if (request.method !== 'rpc.cancel') {
      return false
    }
    const params = request.params
    const cancelRequestId =
      params !== null &&
      typeof params === 'object' &&
      'requestId' in params &&
      typeof params.requestId === 'string'
        ? params.requestId
        : ''
    if (!cancelRequestId) {
      reply(JSON.stringify(this.host.buildError(request.id, 'bad_request', 'Missing requestId')))
      return true
    }
    if (ws) {
      this.host.dispatchAborts?.abortRequest(ws, cancelRequestId)
    }
    reply(
      JSON.stringify(
        successResponse(
          request.id,
          { runtimeId: this.host.runtime.parts.host.getRuntimeId() },
          { cancelled: true }
        )
      )
    )
    return true
  }
}
