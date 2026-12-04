import type { WebSocket } from 'ws'
import { callerScopeOf, devicePrincipalOf } from './pairing/device-principal'
import { registerSocketDeviceKey } from './runtime-rpc-device-key-registration'
import { exchangeSocketPairingTicket } from './runtime-rpc-pairing-ticket-exchange'
import type { AuthenticatedMobileSocket } from '../mobile/mobile-socket-wiring'
import type { RpcContext, RpcRequest } from '../core'
import type { DeviceEntry } from './pairing/device-entry'
import type { WebSocketTransport } from '../transports/websocket/ws-transport'
import { closeWebSocketWithinFlushBound } from '../transports/websocket/ws-bounded-close'
import { RuntimeRpcMobileDevices } from './runtime-rpc-mobile-devices'
import { classifyRuntimeLongPoll } from './runtime-rpc-long-poll'
import type { RpcBinarySender } from '../transports/rpc-binary-sender'
import { limitRuntimeRpcReplySize } from './runtime-rpc-reply-size-limit'
import { injectDeviceScope } from './runtime-rpc-device-scope-stamp'
import {
  effectiveStagedReplyCapabilities,
  RuntimeRpcStagedReplies
} from './runtime-rpc-staged-replies'
import { readTerminalStreamFrameId } from '../../../../shared/terminal/stream/terminal-stream-protocol'
import { MOBILE_RPC_METHOD_ALLOWLIST } from './runtime-rpc-mobile-method-allowlist'
import { MOBILE_RPC_METHOD_ROUTES } from './runtime-rpc-mobile-method-routing'
import { isUntaggedTrackerCall, withDefaultScopeServer } from './runtime-rpc-mobile-tracker-methods'
import { parseExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { WorktreeRemove } from '../../../../shared/rpc-contract/workspaces/worktree-params'
import { createPairingDirectEndpointsReader } from './pairing/network/pairing-direct-endpoints'
import { socketPairingRpcContext } from './runtime-rpc-socket-pairing-context'

export class RuntimeRpcWebSocketDispatch extends RuntimeRpcMobileDevices {
  protected readonly stagedReplies = new RuntimeRpcStagedReplies(() => this.runtime.getRuntimeId())
  private readonly readPairingDirectEndpoints = createPairingDirectEndpointsReader(
    () => this.transports.find((transport) => transport.kind === 'websocket')?.endpoint ?? null
  )

  // Relay only to configured execution hosts; unreachable targets fail, never run locally. Return null after relay/reply.
  private relayMobileRequest(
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
        if (params.success && this.runtime.ownsRecipeWorkspaceRemoval?.(params.data)) {
          return { ...request, params: params.data }
        }
      } catch (error) {
        // Ambiguous ownership must answer the phone instead of leaving it waiting.
        reply(
          JSON.stringify(
            this.buildError(
              request.id,
              'invalid_argument',
              error instanceof Error ? error.message : String(error)
            )
          )
        )
        return null
      }
    }
    // Phone workspace tags cannot choose routing; only this Mac's table does.
    if (target && MOBILE_RPC_METHOD_ROUTES.get(request.method) === 'paired-desktop') {
      return request
    }
    const local = target && this.mobileDesktopRelay?.localRequestFor(request, target.environmentId)
    if (local) {
      return local
    }
    if (!target) {
      reply(
        JSON.stringify(this.buildError(request.id, 'invalid_argument', 'Invalid executionHost'))
      )
    } else if (!socket) {
      reply(
        JSON.stringify(
          this.buildError(
            request.id,
            'remote_runtime_unavailable',
            'Servers are reachable only over an encrypted pairing'
          )
        )
      )
    } else if (!this.mobileDesktopRelay) {
      reply(
        JSON.stringify(
          this.buildError(
            request.id,
            'remote_runtime_unavailable',
            'This computer does not relay to servers'
          )
        )
      )
    } else {
      this.mobileDesktopRelay.forward(
        {
          connectionId: socket.connectionId,
          deviceId: socket.device.deviceId,
          deviceToken: socket.device.clientId,
          clientCapabilities: () => socket.clientCapabilities,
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

  // Why: WebSocket dispatch is streaming (multiple responses) and auths via per-device tokens, not the shared token.
  protected async handleWebSocketMessage(
    rawMessage: string,
    reply: (response: string) => void,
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
      reply(JSON.stringify(this.buildError('unknown', 'bad_request', 'Invalid JSON request')))
      return
    }

    if (typeof request.id !== 'string' || request.id.length === 0) {
      reply(JSON.stringify(this.buildError('unknown', 'bad_request', 'Missing request id')))
      return
    }
    if (typeof request.method !== 'string' || request.method.length === 0) {
      reply(JSON.stringify(this.buildError(request.id, 'bad_request', 'Missing RPC method')))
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
      reply(JSON.stringify(this.buildError(request.id, 'unauthorized', 'Device token mismatch')))
      return
    }
    // E2EE already proves channel identity; request fields cannot substitute credentials.
    const token = boundToken ?? requestToken
    if (!token && !authenticatedSocket) {
      reply(JSON.stringify(this.buildError(request.id, 'unauthorized', 'Missing device token')))
      return
    }
    // Recheck device/credential revision per request so revocation refuses immediately, before socket close.
    const device = authenticatedSocket
      ? this.deviceRegistry?.resolveAuthenticatedPrincipal(authenticatedSocket.device)
      : this.deviceRegistry?.validateToken(token ?? '')
    if (!device) {
      reply(JSON.stringify(this.buildError(request.id, 'unauthorized', 'Invalid device token')))
      return
    }
    const principal = devicePrincipalOf(device, token ?? authenticatedSocket?.device.deviceToken)
    // Part reads are answered here; a request sent through `rpc.callInParts` continues as the one it
    // wraps, and `raw` is that request's text.
    const admitted = this.stagedReplies.admit(request, rawMessage, device.deviceId, reply)
    if (!admitted) {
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
        this.mobileDesktopRelay?.forwardClientCapabilities(authenticatedSocket.connectionId, raw)
      }
      // A phone relayed in from another desktop already got that desktop's default host.
      if (isUntaggedTrackerCall(request) && authenticatedSocket && !device.parentDeviceId) {
        request = await withDefaultScopeServer(request, this.runtime, this.mobileRelayHostCatalog)
      }
      const localRequest = this.relayMobileRequest(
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
    }

    // Why: bind the device to this socket so ws.on('close') knows which client disconnected.
    if (wsTransport && ws) {
      wsTransport.setClientId(ws, principal.deviceId)
    }

    const longPoll = classifyRuntimeLongPoll(request)
    const rejection = this.admitLongPoll(longPoll, device.deviceId)
    if (rejection) {
      reply(JSON.stringify(this.buildError(request.id, 'runtime_busy', rejection)))
      return
    }

    const abortRegistration = ws ? this.registerWebSocketDispatchAbort(ws) : null

    const relayed = device.scope === 'mobile' && device.parentDeviceId !== undefined
    const caps = effectiveStagedReplyCapabilities(authenticatedSocket?.clientCapabilities, relayed)

    // Older pairings lack scope metadata; stamp authenticated scope on status.get.
    const boundedReply = limitRuntimeRpcReplySize(
      request.id,
      reply,
      (id, code, message) => this.buildError(id, code, message),
      admitted.stager(caps, relayed, abortRegistration?.signal, ws)
    )
    const replyForRequest =
      request.method === 'status.get'
        ? (response: string): void => boundedReply(injectDeviceScope(response, device.scope))
        : boundedReply

    const connectionId = ws ? this.mobileSocketWiring?.getConnectionId(ws) : undefined
    try {
      await this.dispatcher.dispatchStreaming(request, replyForRequest, {
        // Validated credentials preserve federation ownership without trusting request fields.
        authenticatedCallerFingerprint: principal.callerFingerprint,
        connectionId,
        clientId: principal.clientId,
        pairedDeviceId: device.deviceId,
        pairedDeviceParentId: device.parentDeviceId,
        // Diet only mobile payloads; retain full web/desktop replies.
        clientKind: device.scope,
        callerScope,
        clientCapabilities: caps,
        capabilitySource: authenticatedSocket?.capabilitySource,
        updateClientCapabilities:
          authenticatedSocket && device.scope === 'mobile'
            ? (next) => {
                authenticatedSocket.clientCapabilities =
                  effectiveStagedReplyCapabilities(next, relayed) ?? next
              }
            : undefined,
        pairing: socketPairingRpcContext(this.mobileRelayPairingProvider, authenticatedSocket),
        pairingDirectEndpoints:
          authenticatedSocket && device.scope === 'mobile'
            ? this.readPairingDirectEndpoints
            : undefined,
        deviceSelf:
          authenticatedSocket && this.deviceRegistry
            ? {
                registerDeviceKey: (params) =>
                  registerSocketDeviceKey(this.deviceRegistry!, authenticatedSocket, params, () =>
                    this.announcePairedDevicesChanged()
                  ),
                exchangePairingTicket: (params) =>
                  exchangeSocketPairingTicket(this.deviceRegistry!, authenticatedSocket, params),
                ...this.desktopAccountSelf(device, authenticatedSocket.connectionId)
              }
            : undefined,
        mobileRelayHosts: this.mobileRelayHostCatalog ?? undefined,
        // Only an authenticated desktop socket can say which installation it is.
        peerDesktops:
          device.scope === 'runtime' && authenticatedSocket
            ? {
                list: (clientInstanceId) =>
                  this.declaredDesktopClients.peers(
                    { connectionId: authenticatedSocket.connectionId, clientInstanceId },
                    (deviceId) => this.deviceRegistry?.getDevice(deviceId) ?? null
                  ),
                declare: (clientInstanceId) =>
                  this.declaredDesktopClients.declare(
                    authenticatedSocket.connectionId,
                    device.deviceId,
                    clientInstanceId
                  )
              }
            : undefined,
        delegatedMobileDevices:
          device.scope === 'runtime'
            ? {
                sync: (phones, clientInstanceId) =>
                  this.syncDelegatedMobileDevices(device.deviceId, phones, {
                    connectionId,
                    clientInstanceId
                  })
              }
            : undefined,
        delegatedPhoneServerOffers: this.delegatedPhoneServerOffers(device),
        signal: abortRegistration?.signal,
        sendBinary,
        closeConnection: ws
          ? (code, reason) => closeWebSocketWithinFlushBound(ws, code, reason)
          : undefined,
        registerBinaryStreamHandler: (streamId, handler) =>
          this.registerBinaryStreamHandler(connectionId, streamId, handler),
        registerBinaryMessageHandler: (handler) =>
          this.registerBinaryMessageHandler(connectionId, handler)
      })
    } finally {
      abortRegistration?.dispose()
      this.releaseLongPoll(longPoll, device.deviceId)
    }
  }

  // Pairing lives above this class in the server chain; RuntimeRpcMobilePairing provides it.
  protected delegatedPhoneServerOffers(
    _device: DeviceEntry
  ): RpcContext['delegatedPhoneServerOffers'] {
    return undefined
  }
}
