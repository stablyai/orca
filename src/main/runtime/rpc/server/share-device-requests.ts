// Calls from a teammate's device on a shared agent: over its own socket, or a message held for it.
import { readBotTeamPausedRefusal } from '#shared/bots/sharing/bot-share-role'
import { DeliverAgainError } from '../../../connector-cloud/connector-deliver-again'
import { randomUUID } from 'node:crypto'
import type { WebSocket } from 'ws'
import type {
  ConnectorDelivery,
  ConnectorDeliveryResult
} from '#shared/connectors/connector-cloud-contract'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '#shared/remote-runtime/protocol/electron-remote-runtime-client-capabilities'
import { remoteRuntimeClientCapabilities } from '#shared/remote-runtime/remote-runtime-client-capabilities'
import { deliverBotShareHeldMessage } from '../../../bots/team-share/bot-share-held-messages'
import { resolveOrcaServerSignIn } from '../../../orca-profiles/orca-server-sign-in-slot'
import { routePeerViewRequest } from '../../../bots/team-share/teammate-peer-view-request'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { RuntimeBotsPart } from '../../agent-session/runtime-bots-part'
import type { RpcRequest } from '../core'
import type { RpcDispatcher } from '../dispatcher'
import type { AuthenticatedMobileSocket } from '../mobile/mobile-socket-wiring'
import type { BuildRpcError } from '../responses/rpc-response'
import type { RpcBinarySender } from '../transports/rpc-binary-sender'
import type { DeviceRequests } from './device-requests'
import type { BotShareDevice, BotShareGrant } from './pairing/bot-share-device-store'
import { botShareCallerScopeOf, botSharePrincipalOf } from './pairing/device-principal'
import type { HostPairingIdentity } from './pairing/host-pairing-identity'
import type { RuntimeRpcStagedReplies } from './runtime-rpc-staged-replies'
import type { TeammateDevices } from './teammate-devices'

export class ShareDeviceRequests {
  constructor(
    private readonly host: {
      identity: Pick<HostPairingIdentity, 'botShareDevices' | 'e2eeKeypair'>
      teammateDevices: Pick<TeammateDevices, 'phones'>
      stagedReplies: Pick<RuntimeRpcStagedReplies, 'admit'>
      deviceRequests: Pick<DeviceRequests, 'dispatch'>
      dispatcher: Pick<RpcDispatcher, 'dispatch'>
      runtime: { parts: { bots: Pick<RuntimeBotsPart, 'records'> } }
      buildError: BuildRpcError
    }
  ) {}

  async dispatch(
    request: RpcRequest,
    rawMessage: string,
    reply: (response: string, method?: string) => void,
    sendBinary: RpcBinarySender,
    ws: WebSocket | undefined,
    socket: AuthenticatedMobileSocket,
    share: BotShareGrant
  ): Promise<void> {
    const receivedAt = performance.now()
    // A share socket is checked against its own store only, and gets none of a pairing's powers.
    const shareDevice = this.host.identity.botShareDevices?.resolveAuthenticatedPrincipal(
      socket.device.deviceId,
      share
    )
    const { shareRoles } = this.host.runtime.parts.bots.records
    if (shareDevice && shareRoles.accessOf(shareDevice) !== 'full') {
      // Their list and refusals name the owner, whose sign-in a desktop loads on first use.
      await resolveOrcaServerSignIn().catch(() => null)
    }
    // Read after the wait: it may have ended meanwhile.
    const access = shareDevice ? shareRoles.accessOf(shareDevice) : 'none'
    if (!shareDevice || access === 'none') {
      reply(JSON.stringify(this.host.buildError(request.id, 'unauthorized', 'Invalid device')))
      return
    }
    const { accountPhone } = shareDevice
    if (this.host.teammateDevices.phones.refuses(accountPhone, request.method)) {
      reply(JSON.stringify(this.host.buildError(request.id, 'phone_pass_required', 'No pass')))
      return
    }
    const callerScope = botShareCallerScopeOf(shareDevice, socket.clientCapabilities, access)
    const route = routePeerViewRequest(
      request,
      {
        scope: callerScope,
        deviceId: shareDevice.deviceId,
        view: socket.device.teammateView
      },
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
    const deviceId = viewed?.deviceId ?? shareDevice.deviceId
    const admitted = this.host.stagedReplies.admit(
      viewed?.request ?? request,
      rawMessage,
      deviceId,
      reply
    )
    if (!admitted) {
      return
    }
    const target = {
      deviceId,
      parentDeviceId: shareDevice.parentDeviceId,
      scope: shareDevice.scope,
      principal: botSharePrincipalOf(shareDevice),
      callerScope: viewed?.callerScope ?? callerScope,
      stager: admitted.stager,
      receivedAt,
      ...(viewed ? { view: viewed.view } : {})
    }
    await this.host.deviceRequests.dispatch(
      admitted.request,
      reply,
      sendBinary,
      ws,
      socket,
      target,
      {
        renewPhonePass:
          accountPhone && ((token) => this.host.teammateDevices.phones.renew(accountPhone, token))
      }
    )
  }

  /** A teammate's message held while this host was away: see `deliverBotShareHeldMessage`. */
  async deliverHeldMessage(
    delivery: Extract<ConnectorDelivery, { kind: 'share_send' }>
  ): Promise<ConnectorDeliveryResult> {
    const devices = this.host.identity.botShareDevices
    if (!devices) {
      return { outcome: 'refused', reason: 'unknown_device' }
    }
    return await deliverBotShareHeldMessage(
      {
        hostKeypair: this.host.identity.e2eeKeypair,
        bots: this.host.runtime.parts.bots.records,
        devices,
        call: (device, method, params) => this.callAs(device, method, params),
        fence: (sessionId) =>
          getStructuredAgentSessionHost()?.deps.store.getConversation(sessionId)?.currentFence ??
          null
      },
      delivery
    )
  }

  /** One call as a share device with no socket (its held message), admitted as its socket's calls
   *  are: the share allowlist and guard, then the handler. */
  async callAs(device: BotShareDevice, method: string, params: unknown): Promise<unknown> {
    const access = this.host.runtime.parts.bots.records.shareRoles.accessOf(device)
    if (access === 'none') {
      throw new Error('Invalid device')
    }
    const principal = botSharePrincipalOf(device)
    const clientCapabilities = remoteRuntimeClientCapabilities(
      ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES
    )
    const response = await this.host.dispatcher.dispatch(
      { id: randomUUID(), authToken: '', method, params },
      {
        authenticatedCallerFingerprint: principal.callerFingerprint,
        clientId: principal.clientId,
        pairedDeviceId: device.deviceId,
        pairedDeviceParentId: device.parentDeviceId,
        // As the teammate's desktop would send it live: its handshake's capabilities, which take a
        // send's answer at acceptance.
        clientKind: 'runtime',
        callerScope: botShareCallerScopeOf(device, clientCapabilities, access),
        clientCapabilities
      }
    )
    if (!response.ok) {
      if (readBotTeamPausedRefusal(response.error.data)) {
        throw new DeliverAgainError(response.error.message)
      }
      throw new Error(response.error.message || response.error.code)
    }
    return response.result
  }
}
