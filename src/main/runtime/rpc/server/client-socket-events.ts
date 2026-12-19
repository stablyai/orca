import type { SidebarInputs } from '../../sidebar-inputs/sidebar-inputs-contract'
import { AGENT_LAUNCH_RUNTIME_CAPABILITY } from '#shared/agent-launch/contracts/agent-launch-runtime-capability'
import type { MobileDesktopRelay } from '../../mobile-desktop-relay/mobile-desktop-relay'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { RuntimeEvents } from '../../events/runtime-events-contract'
import type { RuntimeBotsPart } from '../../agent-session/runtime-bots-part'
import type { RuntimeHostPart } from '../../construction/runtime-host-part'
import type { TerminalViewsPart } from '../../terminal/view/terminal-views-part'
import { revokeRuntimePanelOwner } from '../methods/plugins/plugin-rpc-slots'
import type { AuthenticatedMobileSocket } from '../mobile/mobile-socket-wiring'
import type { AuthenticatedSourceRecorder } from './network-source-policy-store'
import type { AccountPhoneSessions } from './pairing/account-phone-sessions'
import type { DeclaredDesktopClients } from './pairing/declared-desktop-clients'
import type { DeviceEntry } from './pairing/device-entry'
import type { PairingNotices } from './pairing/pairing-notices'
import type { RelayPairingLink } from './pairing/relay-pairing-link'
import type { OrcaRuntimeRpcServerOptions } from './runtime-rpc-pairing-types'
import type { RuntimeRpcStagedReplies } from './runtime-rpc-staged-replies'
import type { SocketBinaryStreams } from './socket-binary-streams'
import type { TeammateDevices } from './teammate-devices'
import type { WebSocketDispatchAborts } from './web-socket-dispatch-aborts'

type ClientSocketEventsHost = {
  accountPhones: Pick<AccountPhoneSessions, 'connected'>
  teammateDevices: Pick<TeammateDevices, 'phones'>
  sourceRecorder: Pick<AuthenticatedSourceRecorder, 'note'>
  notices: Pick<PairingNotices, 'notifyDesktop'>
  relayPairing: Pick<RelayPairingLink, 'demandChanged'>
  serverRelay: { readonly relay: Pick<MobileDesktopRelay, 'closePhoneConnection'> | null }
  dispatchAborts: Pick<WebSocketDispatchAborts, 'abortAll'>
  stagedReplies: Pick<RuntimeRpcStagedReplies, 'dropSocket'>
  binaryStreams: Pick<SocketBinaryStreams, 'closeChannels' | 'dropHandlers'>
  desktopClients: Pick<DeclaredDesktopClients, 'forget'>
  remoteClientReady: OrcaRuntimeRpcServerOptions['onRemoteRuntimeClientReady']
  placeUnshownTerminals: () => void
  forgetPeerViewPicks: (device: AuthenticatedMobileSocket['device']) => void
  sidebar: Pick<SidebarInputs, 'sidebarFacts'>
  runtime: Pick<OrcaRuntimeService, 'stagedFileSaves'> & {
    parts: {
      events: { subscriptions: Pick<RuntimeEvents['subscriptions'], 'cleanupForConnection'> }
      bots: Pick<RuntimeBotsPart, 'phoneAccess'>
      host: Pick<RuntimeHostPart, 'noteAgentLaunchClientReady'>
      views: Pick<TerminalViewsPart, 'onClientDisconnected'>
    }
  }
}

/** What a client's sign-in starts on this host, and what its socket's end releases. */
export class ClientSocketEvents {
  constructor(private readonly host: ClientSocketEventsHost) {}

  ready(socket: AuthenticatedMobileSocket, firstPairedDevice: DeviceEntry | undefined): void {
    const { host } = this
    host.accountPhones.connected(socket)
    host.teammateDevices.phones.connected(socket)
    if (socket.transport.transport === 'direct') {
      host.sourceRecorder.note(socket.transport.sourceClass)
    }
    if (firstPairedDevice) {
      this.announceFirstPairing(socket, firstPairedDevice)
    }
    host.relayPairing.demandChanged()
    if (socket.clientCapabilities.includes(AGENT_LAUNCH_RUNTIME_CAPABILITY)) {
      host.runtime.parts.host.noteAgentLaunchClientReady()
    }
    // Publish every live host terminal as a tab on attach.
    host.placeUnshownTerminals()

    // Update capabilities once per socket; only phones send their own later update. A
    // teammate's window never changes how this host raises its own unread flags.
    if (socket.device.scope === 'runtime' && !socket.device.botShare) {
      this.noteRemoteClientReady(socket)
      host.sidebar.sidebarFacts?.noteRuntimeClient(socket.connectionId, socket.clientCapabilities)
    }
  }

  released(socket: AuthenticatedMobileSocket): void {
    const { host } = this
    host.dispatchAborts.abortAll(socket.ws)
    host.stagedReplies.dropSocket(socket.ws)
    host.serverRelay.relay?.closePhoneConnection(socket.connectionId)
    host.binaryStreams.closeChannels(socket.connectionId)
    // Stream cleanup is socket-scoped; disconnect state spans all transports for that device.
    host.runtime.parts.events.subscriptions.cleanupForConnection(socket.connectionId)
    revokeRuntimePanelOwner(socket.connectionId)
    // Optional: runtime stand-ins without staged saves must still close cleanly.
    void host.runtime.stagedFileSaves?.abortConnection(socket.connectionId)
    host.binaryStreams.dropHandlers(socket.connectionId)
    host.desktopClients.forget(socket.connectionId)
    host.forgetPeerViewPicks(socket.device)
  }

  /** The device's last socket closed. */
  deviceLeft(device: AuthenticatedMobileSocket['device']): void {
    this.host.runtime.parts.views.onClientDisconnected(device.deviceId)
    if (device.clientId !== device.deviceId) {
      this.host.runtime.parts.views.onClientDisconnected(device.clientId)
    }
  }

  private announceFirstPairing(
    { transport }: AuthenticatedMobileSocket,
    { accountPhone, deviceId, name, scope }: DeviceEntry
  ): void {
    const tell = (): boolean =>
      this.host.notices.notifyDesktop({
        kind: 'device-paired',
        deviceId,
        deviceName: name,
        scope,
        source: transport.transport === 'relay' ? 'relay' : (transport.sourceClass ?? 'private'),
        pairedAt: Date.now(),
        ...(accountPhone ? { viaAccount: true } : {})
      })
    if (accountPhone) {
      void this.host.runtime.parts.bots.phoneAccess?.phones.announceOnce(accountPhone, tell)
    } else {
      tell()
    }
  }

  private noteRemoteClientReady(socket: AuthenticatedMobileSocket): void {
    const observer = this.host.remoteClientReady
    if (!observer) {
      return
    }
    const {
      device: { pairingReach },
      transport
    } = socket
    if (
      pairingReach !== 'this-computer' &&
      (transport.transport === 'relay' ||
        transport.offComputer ||
        (pairingReach === 'network' && observer.includeForwardedPairings))
    ) {
      observer.notify()
    }
  }
}
