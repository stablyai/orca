import { BotSharePhoneCredentialOutbox } from '../../../../bots/team-share/bot-share-phone-credentials'
import { teamSharingOn } from '../../../../bots/team-share/team-sharing-switch'
import { forgetPairedDeviceBrowserTabs } from '../../../browser/client-pages/client-hosted-browser-tab-records'
import { forgetDesktopBrowserBridgeDevice } from '../../../desktop-browser-bridge/desktop-browser-bridge-routing-state'
import { runtimeMediaStreams } from '../../../files/runtime-media-streams'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { settleRemovedPairedClient } from '../../../orchestration/federation/client-asks/client-ask-queue'
import { isStructuredNativeChatDefaultFor } from '../../methods/structured-sessions/structured-agent-session-policy'
import type { ClientSockets } from '../client-sockets'
import type { LiveTransports } from '../live-transports'
import { MobilePairingOffers } from '../mobile-pairing-offers'
import { AuthenticatedSourceRecorder } from '../network-source-policy-store'
import { PairedServerRelay } from '../paired-server-relay'
import { TeammateDeviceOffers } from '../teammate-device-offers'
import { TeammateDevices } from '../teammate-devices'
import type { WebSocketListener } from '../websocket-listener'
import { AccountPhoneSessions } from './account-phone-sessions'
import { DeclaredDesktopClients } from './declared-desktop-clients'
import { DelegatedPhoneSync } from './delegated-phone-sync'
import type { DeviceEntry } from './device-entry'
import { DirectPairingOffers } from './direct-pairing-offers'
import { HostPairingIdentity } from './host-pairing-identity'
import { PairedDeviceAdmin } from './paired-device-admin'
import { PairedDeviceNames } from './paired-device-names'
import { PairedDeviceRemoval } from './paired-device-removal'
import { PairingNotices } from './pairing-notices'
import { RelayDeviceBindings } from './relay-device-bindings'
import { RelayPairingLink } from './relay-pairing-link'
import { RevokedCredentialCleanup } from './revoked-credential-cleanup'

type PairingPartsHost = {
  runtime: OrcaRuntimeService
  userDataPath: string
  enableWebSocket: boolean
  servesWebClient: boolean
  transports: Pick<LiveTransports, 'webSocketEndpoint'>
  sockets: Pick<ClientSockets, 'close' | 'current' | 'terminateDevice'>
  listener: () => Pick<WebSocketListener, 'bound' | 'ensureNetworkExposure' | 'exposureBindHost'>
}

/** Builds what knows this host's paired devices: who they are, how one is added, and how one ends. */
export function createPairingParts(host: PairingPartsHost) {
  const { runtime, userDataPath, enableWebSocket, servesWebClient, transports, sockets } = host
  const removeDevices = (devices: readonly DeviceEntry[]): boolean => removal.remove(devices)
  const settleRemovedClient = (device: { deviceId: string; name: string | null }): void =>
    settleRemovedPairedClient(runtime, device)

  const relayPairing = new RelayPairingLink()
  const credentials = new RevokedCredentialCleanup(userDataPath, relayPairing)
  const phoneCredentials = new BotSharePhoneCredentialOutbox(
    userDataPath,
    () => runtime.getConnectorCloud(),
    teamSharingOn
  )
  const sourceRecorder = new AuthenticatedSourceRecorder(userDataPath)

  const notices: PairingNotices = new PairingNotices({
    relayedPhonesChanged: () => serverRelay.queuePhonesChanged()
  })
  const identity = new HostPairingIdentity({
    userDataPath,
    enableWebSocket,
    runtime,
    pairedDevicesChanged: (change) => {
      // An edit to the registry on disk bypasses PairedDeviceRemoval.
      for (const id of change.removedRuntimeDeviceIds) {
        runtimeMediaStreams.revokeDevice(id)
        sockets.terminateDevice(id)
      }
      notices.pairedDevicesChanged(change)
    }
  })
  const desktopClients = new DeclaredDesktopClients()
  const serverRelay = new PairedServerRelay({
    userDataPath,
    identity,
    nativeChatDefault: (agent) => isStructuredNativeChatDefaultFor(runtime.parts.host, agent),
    savedSessionOf: (hostId) => runtime.parts.sessions.getWorkspaceSessionForHost(hostId),
    events: runtime.parts.events,
    sidebar: runtime.parts.sidebar,
    window: runtime.parts.window,
    workers: runtime.parts.workers,
    workspaces: runtime.parts.workspaces,
    runtime
  })

  const removal: PairedDeviceRemoval = new PairedDeviceRemoval({
    identity,
    credentials,
    relayPairing,
    sockets,
    forgetNavigationState: (deviceId) => runtime.parts.tabs.forgetClientNavigationState(deviceId),
    forgetPairedComputer: (device) => {
      settleRemovedClient(device)
      forgetPairedDeviceBrowserTabs(runtime, device.deviceId)
      forgetDesktopBrowserBridgeDevice(runtime, device.deviceId)
    }
  })
  const accountPhones = new AccountPhoneSessions({
    phoneOf: (deviceId) => identity.deviceRegistry?.getDevice(deviceId)?.accountPhone,
    closeSockets: (ended) => sockets.close(ended),
    access: () => runtime.phoneAccess,
    check: (phone, token) => runtime.phoneAccess?.renew(phone, token),
    devices: () => identity.deviceRegistry?.listDevices() ?? [],
    revoke: (device) => removeDevices([device])
  })
  const pairedDevices = new PairedDeviceAdmin({ identity, accountPhones, removeDevices })
  const deviceNames = new PairedDeviceNames({
    identity,
    listBots: () => runtime.parts.bots.records.list(),
    desktopClients
  })
  const delegatedPhones = new DelegatedPhoneSync({ identity, desktopClients, removeDevices })
  const teammateDevices = new TeammateDevices({
    store: () => identity.botShareDevices,
    registry: () => identity.deviceRegistry,
    sockets: () => sockets.current,
    teammates: () => runtime.phoneAccess?.teammates,
    queueRelayDeviceRevoke: credentials.queueRelayRevoke,
    removePhoneCredential: (phone) => phoneCredentials.remove(phone),
    relayDemandChanged: () => relayPairing.demandChanged(),
    forgetNavigationState: (deviceId) => runtime.parts.tabs.forgetClientNavigationState(deviceId),
    settleRemovedClient
  })

  const relayBindings = new RelayDeviceBindings({ identity, credentials, relayPairing })
  const directOffers = new DirectPairingOffers({
    identity,
    transports,
    servesWebClient
  })
  const mobileOffers = new MobilePairingOffers({
    validatePrerequisites: (args) => directOffers.validatePrerequisites(args),
    getRelayProvider: () => relayPairing.provider,
    getRelayProviderInstaller: () => relayPairing.installer,
    getDeviceRegistry: () => identity.deviceRegistry,
    getE2EEPublicKey: () => identity.publicKeyB64,
    createDirectOffer: (args) => directOffers.create({ ...args, scope: 'mobile' }),
    setRelayDeviceBinding: (deviceId, binding) => relayBindings.bind(deviceId, binding),
    queueRelayDeviceRevoke: credentials.queueRelayRevoke,
    ensureNetworkExposure: () => host.listener().ensureNetworkExposure(),
    extendAccountPhone: (pass) => accountPhones.extend(pass)
  })
  const teammateDeviceOffers = new TeammateDeviceOffers(teammateDevices, {
    store: () => identity.botShareDevices,
    relayProvider: () => relayPairing.provider,
    hostPublicKeyB64: () => identity.publicKeyB64,
    setRelayDeviceBinding: (deviceId, binding) => relayBindings.bind(deviceId, binding),
    queueRelayDeviceRevoke: credentials.queueRelayRevoke,
    teammates: () => runtime.phoneAccess?.teammates,
    bots: () => runtime.parts.bots.records.list(),
    connectorCloud: () => runtime.getConnectorCloud()
  })
  // What minting an offer asks of the server, for its owner and for clients already paired.
  const offers = {
    createMobilePairingOffer: mobileOffers.create.bind(mobileOffers),
    createPairingOffer: directOffers.create.bind(directOffers),
    discardPendingMobilePairingDevice: mobileOffers.discardPending.bind(mobileOffers),
    ensureNetworkExposure: () => host.listener().ensureNetworkExposure(),
    getBoundWebSocketHost: () => host.listener().bound,
    getDeviceRegistry: () => identity.deviceRegistry,
    getNetworkExposureBindHost: () => host.listener().exposureBindHost
  }

  return {
    accountPhones,
    credentials,
    delegatedPhones,
    desktopClients,
    deviceNames,
    directOffers,
    identity,
    mobileOffers,
    notices,
    offers,
    pairedDevices,
    phoneCredentials,
    relayBindings,
    relayPairing,
    removeDevices,
    serverRelay,
    sourceRecorder,
    teammateDeviceOffers,
    teammateDevices
  }
}
