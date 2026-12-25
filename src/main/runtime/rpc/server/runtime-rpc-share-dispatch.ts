// Calls from a teammate's device on a shared agent: over its own socket, or a message held for it.
import type { WebSocket } from 'ws'
import type {
  ConnectorDelivery,
  ConnectorDeliveryResult
} from '../../../../shared/connectors/connector-cloud-contract'
import { deliverBotShareHeldMessage } from '../../../bots/team-share/bot-share-held-messages'
import { routePeerViewRequest } from '../../../bots/team-share/teammate-peer-view-request'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { RpcRequest } from '../core'
import type { AuthenticatedMobileSocket } from '../mobile/mobile-socket-wiring'
import type { RpcBinarySender } from '../transports/rpc-binary-sender'
import type { BotShareGrant } from './pairing/bot-share-device-store'
import { botShareCallerScopeOf, botSharePrincipalOf } from './pairing/device-principal'
import { settleRemovedPairedClient } from '../../orchestration/federation/client-asks/client-ask-queue'
import { TeammateDevices } from './teammate-devices'
import { RuntimeRpcDeviceDispatch } from './runtime-rpc-device-dispatch'

export class RuntimeRpcShareDispatch extends RuntimeRpcDeviceDispatch {
  protected readonly teammateDevices = new TeammateDevices({
    store: () => this.botShareDevices,
    registry: () => this.deviceRegistry,
    sockets: () => this.mobileSocketWiring,
    teammates: () => this.runtime.phoneAccess?.teammates,
    queueRelayDeviceRevoke: (binding) => this.queueRelayDeviceRevoke(binding),
    removePhoneCredential: (phone) => this.phoneCredentialOutbox.remove(phone),
    relayDemandChanged: () => this.mobileRelayPairingProvider?.onDemandStateChanged?.(),
    forgetNavigationState: (deviceId) => this.runtime.forgetClientNavigationState(deviceId),
    settleRemovedClient: (device) => settleRemovedPairedClient(this.runtime, device)
  })

  protected async dispatchForShare(
    request: RpcRequest,
    rawMessage: string,
    reply: (response: string, method?: string) => void,
    sendBinary: RpcBinarySender,
    ws: WebSocket | undefined,
    socket: AuthenticatedMobileSocket,
    share: BotShareGrant
  ): Promise<void> {
    // A share socket is checked against its own store only, and gets none of a pairing's powers.
    const shareDevice = this.botShareDevices?.resolveAuthenticatedPrincipal(
      socket.device.deviceId,
      share
    )
    if (!shareDevice) {
      reply(JSON.stringify(this.buildError(request.id, 'unauthorized', 'Invalid device')))
      return
    }
    const { accountPhone } = shareDevice
    if (this.teammateDevices.phones.refuses(accountPhone, request.method)) {
      reply(JSON.stringify(this.buildError(request.id, 'phone_pass_required', 'No pass')))
      return
    }
    const callerScope = botShareCallerScopeOf(shareDevice, socket.clientCapabilities)
    const route = routePeerViewRequest(
      request,
      {
        scope: callerScope,
        deviceId: shareDevice.deviceId,
        view: socket.device.teammateView
      },
      this.runtime.bots.list()
    )
    if (route.kind === 'refused') {
      reply(JSON.stringify(this.buildError(request.id, 'forbidden', 'unknown_tab_list_person')))
      return
    }
    if (route.kind === 'quiet') {
      return
    }
    const viewed = route.kind === 'view' ? route : null
    const deviceId = viewed?.deviceId ?? shareDevice.deviceId
    const admitted = this.stagedReplies.admit(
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
      ...(viewed ? { view: viewed.view } : {})
    }
    await this.dispatchForDevice(admitted.request, reply, sendBinary, ws, socket, target, {
      renewPhonePass:
        accountPhone && ((token) => this.teammateDevices.phones.renew(accountPhone, token))
    })
  }

  /** A teammate's message held while this host was away: see `deliverBotShareHeldMessage`. */
  async deliverBotShareHeldMessage(
    delivery: Extract<ConnectorDelivery, { kind: 'share_send' }>
  ): Promise<ConnectorDeliveryResult> {
    const devices = this.botShareDevices
    if (!devices) {
      return { outcome: 'refused', reason: 'unknown_device' }
    }
    return await deliverBotShareHeldMessage(
      {
        hostKeypair: this.e2eeKeypair,
        bots: this.runtime.bots,
        devices,
        call: (device, method, params) => this.callAsBotShareDevice(device, method, params),
        fence: (sessionId) =>
          getStructuredAgentSessionHost()?.deps.store.getConversation(sessionId)?.currentFence ??
          null
      },
      delivery
    )
  }
}
