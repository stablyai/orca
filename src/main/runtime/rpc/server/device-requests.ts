// One authenticated device's call, once its message is parsed and routed: shared by full pairings and
// teammates' share devices, which get only what `dispatch` gives every device.
import type { WebSocket } from 'ws'
import { readsStagedGitDiff } from '#shared/git/diff/git-diff-transport-budget'
import { RUNTIME_RPC_STAGED_REPLY_CLIENT_CAPABILITY } from '#shared/remote-runtime/rpc/runtime-rpc-staged-reply'
import type { PersonWorkspaceKey } from '../../../../shared/workspace/identity/person-workspace-key'
import { isEndResult } from '../../../../shared/remote-runtime/control/remote-runtime-shared-control-protocol'
import {
  isBinaryChannelNumber,
  RUNTIME_BINARY_CHANNELS_CAPABILITY
} from '../../../../shared/remote-runtime/protocol/runtime-binary-channel'
import type { DeviceScope } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  channelTerminalStreamEnd,
  isTerminalStreamEnd,
  olderWindowTerminalStreamEnd
} from '../../../../shared/terminal/stream/terminal-stream-end-verdict'
import { homeAnswerToView } from '../../../bots/team-share/teammate-view-caller'
import type { RpcCallerScope } from '../callers/rpc-caller-scope'
import { parseRuntimeClientCapabilities } from '../callers/runtime-client-capabilities'
import type { RpcRequest, RpcResponse } from '../core'
import type { RpcDispatcher } from '../dispatcher'
import type { AuthenticatedMobileSocket } from '../mobile/mobile-socket-wiring'
import type { BuildRpcError } from '../responses/rpc-response'
import type { RpcBinarySender } from '../transports/rpc-binary-sender'
import type { ClientSockets } from './client-sockets'
import type { LongPollAdmission } from './long-poll-admission'
import type { PairedDeviceContext } from './paired-device-contexts'
import type { DevicePrincipal } from './pairing/device-principal'
import type { RelayPairingLink } from './pairing/relay-pairing-link'
import type { OpenedBinaryChannel } from './runtime-binary-channels'
import { injectDeviceScope } from './runtime-rpc-device-scope-stamp'
import { classifyRuntimeLongPoll } from './runtime-rpc-long-poll'
import { limitRuntimeRpcReplySize } from './runtime-rpc-reply-size-limit'
import { socketPairingRpcContext } from './runtime-rpc-socket-pairing-context'
import {
  effectiveStagedReplyCapabilities,
  type AdmittedRpcRequest,
  type RuntimeRpcStagedReplies
} from './runtime-rpc-staged-replies'
import type { SocketBinaryStreams } from './socket-binary-streams'
import type { WebSocketDispatchAborts } from './web-socket-dispatch-aborts'

export class DeviceRequests {
  constructor(
    private readonly host: {
      dispatcher: Pick<RpcDispatcher, 'dispatchStreamingObjects'>
      longPolls: Pick<LongPollAdmission, 'admit' | 'release'>
      dispatchAborts: Pick<WebSocketDispatchAborts, 'register'>
      stagedReplies: Pick<RuntimeRpcStagedReplies, 'stagerFor'>
      sockets: Pick<ClientSockets, 'connectionIdOf'>
      binaryStreams: Pick<SocketBinaryStreams, 'openChannel' | 'onTerminalFrame' | 'onRawMessage'>
      relayPairing: Pick<RelayPairingLink, 'provider'>
      buildError: BuildRpcError
    }
  ) {}

  /** One authenticated device's call: long-poll budget, reply bounds, its own connection's Relay
   *  credential, then dispatch under its proven scope. `paired` holds what only a full pairing gets. */
  async dispatch(
    request: RpcRequest,
    reply: (response: string) => void,
    sendBinary: RpcBinarySender,
    ws: WebSocket | undefined,
    authenticatedSocket: AuthenticatedMobileSocket | undefined,
    device: {
      deviceId: string
      parentDeviceId: string | undefined
      scope: DeviceScope
      principal: DevicePrincipal
      callerScope: RpcCallerScope
      /** A teammate's view of another's workspace: its answers name the view where the Home is. */
      view?: PersonWorkspaceKey
      /** Caller-read stager when admitted via `stagedReplies.admit(...)`. */
      stager?: AdmittedRpcRequest['stager']
      /** Stamped on this connection's status.get, beside the runtime's own capabilities. */
      connectionCapabilities?: readonly string[]
      /** Monotonic timestamp when the transport frame reached the server. */
      receivedAt?: number
    },
    paired: Partial<PairedDeviceContext> = {}
  ): Promise<void> {
    const { principal, callerScope } = device

    const longPoll = classifyRuntimeLongPoll(request)
    const rejection = this.host.longPolls.admit(longPoll, ws)
    if (rejection) {
      reply(JSON.stringify(this.host.buildError(request.id, 'runtime_busy', rejection)))
      return
    }

    const abortRegistration = ws ? this.host.dispatchAborts.register(ws) : null

    const relayed = device.scope === 'mobile' && device.parentDeviceId !== undefined
    const negotiated = effectiveStagedReplyCapabilities(
      authenticatedSocket?.clientCapabilities,
      relayed
    )
    // A desktop opts in per diff. Its other calls and streams still share a single-frame socket.
    const stagedDiff =
      device.scope === 'runtime' &&
      device.parentDeviceId === undefined &&
      request.binaryChannel === undefined &&
      readsStagedGitDiff(request.method, negotiated)
    const caps = stagedDiff
      ? [...(negotiated ?? []), RUNTIME_RPC_STAGED_REPLY_CLIENT_CAPABILITY]
      : negotiated

    // Older pairings lack scope metadata; stamp authenticated scope on status.get.
    const boundedReply = limitRuntimeRpcReplySize(
      request.id,
      reply,
      this.host.buildError,
      device.stager
        ? device.stager(caps, relayed, abortRegistration?.signal, ws, stagedDiff)
        : this.host.stagedReplies.stagerFor(
            caps,
            request.id,
            device.deviceId,
            abortRegistration?.signal,
            stagedDiff ? { socket: ws } : undefined
          )
    )
    const replyForRequest =
      request.method === 'status.get'
        ? (response: string): boolean =>
            boundedReply(injectDeviceScope(response, device.scope, device.connectionCapabilities))
        : boundedReply

    const socketConnectionId = ws ? this.host.sockets.connectionIdOf(ws) : undefined
    const channel = this.openRequestBinaryChannel(
      request,
      socketConnectionId,
      authenticatedSocket,
      sendBinary
    )
    if (channel && 'error' in channel) {
      abortRegistration?.dispose()
      this.host.longPolls.release(longPoll, ws)
      reply(JSON.stringify(this.host.buildError(request.id, 'bad_request', channel.error)))
      return
    }
    // A stream on a channel lives until a reply ends it (an answer, an error or `end`; the client
    // ends it there too), the client closes the channel, or the socket closes. A subscribe handler
    // returns once it registers, so its return is not the stream's end.
    const sendReply = (answer: RpcResponse): void => {
      const viewed =
        device.view && answer.ok
          ? { ...answer, result: homeAnswerToView(answer.result, device.view) }
          : answer
      const ended =
        channel && viewed.ok && isTerminalStreamEnd(viewed.result) ? viewed.result : null
      const response =
        ended && viewed.ok ? { ...viewed, result: channelTerminalStreamEnd(ended) } : viewed
      const whole = replyForRequest(JSON.stringify(response))
      if (!whole || !response.ok || !response.streaming || isEndResult(response.result)) {
        channel?.release()
      } else if (ended) {
        channel?.sendBinary(olderWindowTerminalStreamEnd(ended))
      }
    }
    // A stream on a binary channel is its own connection, as if it had a socket of its own.
    const connectionId = channel?.connectionId ?? socketConnectionId
    const signal =
      channel && abortRegistration
        ? AbortSignal.any([abortRegistration.signal, channel.signal])
        : (channel?.signal ?? abortRegistration?.signal)
    try {
      await this.host.dispatcher.dispatchStreamingObjects(request, sendReply, {
        // Validated credentials preserve federation ownership without trusting request fields.
        authenticatedCallerFingerprint: principal.callerFingerprint,
        connectionId,
        clientId: principal.clientId,
        pairedDeviceId: device.deviceId,
        pairedDeviceParentId: device.parentDeviceId,
        // Diet only mobile payloads; retain full web/desktop replies.
        clientKind: device.scope,
        callerScope,
        receivedAt: device.receivedAt,
        // A stream on a channel reads by what its own socket would have declared.
        clientCapabilities: channel?.capabilities.current ?? caps,
        capabilitySource: channel?.capabilities ?? authenticatedSocket?.capabilitySource,
        pairing: socketPairingRpcContext(this.host.relayPairing.provider, authenticatedSocket),
        ...paired,
        signal,
        sendBinary: channel?.sendBinary ?? sendBinary,
        registerBinaryStreamHandler: (streamId, handler) =>
          this.host.binaryStreams.onTerminalFrame(connectionId, streamId, handler),
        registerBinaryMessageHandler: (handler) =>
          this.host.binaryStreams.onRawMessage(connectionId, handler)
      })
    } finally {
      abortRegistration?.dispose()
      this.host.longPolls.release(longPoll, ws)
    }
  }

  private openRequestBinaryChannel(
    request: RpcRequest,
    socketConnectionId: string | undefined,
    authenticatedSocket: AuthenticatedMobileSocket | undefined,
    sendBinary: RpcBinarySender
  ): OpenedBinaryChannel | { error: string } | null {
    if (request.binaryChannel === undefined) {
      return null
    }
    if (
      !socketConnectionId ||
      !authenticatedSocket?.clientCapabilities.includes(RUNTIME_BINARY_CHANNELS_CAPABILITY)
    ) {
      return { error: 'Binary channels are not available on this connection.' }
    }
    if (!isBinaryChannelNumber(request.binaryChannel)) {
      return { error: 'Binary channel must be an integer from 1 to 2^32-1.' }
    }
    // Its own socket declared the stream's capabilities; without them it reads by this socket's.
    const capabilities = Array.isArray(request.binaryChannelCapabilities)
      ? parseRuntimeClientCapabilities(request.binaryChannelCapabilities)
      : authenticatedSocket.clientCapabilities
    return this.host.binaryStreams.openChannel(
      socketConnectionId,
      request.binaryChannel,
      sendBinary,
      capabilities
    )
  }
}
