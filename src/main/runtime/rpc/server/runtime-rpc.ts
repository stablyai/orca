// Why: the single security boundary for the bundled CLI — auth-token enforcement, metadata publication, transport orchestration.
import type { BotShareProvisionPhoneParams } from '../../../../shared/bots/sharing/bot-share-phone'
import type { DesktopPairingNotification } from '../../../../shared/remote-runtime/pairing/desktop-pairing-notification'
import {
  ORCAD_IDLE_STOP_CLOSE_CODE,
  ORCAD_IDLE_STOP_CLOSE_REASON,
  ORCAD_IDLE_STOP_TERMINALS_ENDED_REASON,
  ORCAD_STOPPING_CLOSE_CODE,
  ORCAD_STOPPING_CLOSE_REASON
} from '../../../../shared/remote-runtime/orcad-lifecycle/orcad-idle-stop-signal'
import type {
  ConnectorDelivery,
  ConnectorDeliveryResult
} from '../../../../shared/connectors/connector-cloud-contract'
import type { BotShareDevices } from '../../../bots/team-share/bot-share-access'
import type { RemovedPhoneSignOut } from '../../../phone-account-access/signed-in-phones'
import type {
  RelayDeviceBinding,
  RelayRevokeOutbox
} from '../../mobile-cloud-relay/pairing/relay-revoke-outbox'
import type { MobileDesktopRelayHosts } from '../../mobile-desktop-relay/mobile-desktop-relay-hosts'
import type { PushUnregisterOutbox } from '../../push/push-unregister-outbox'
import type { MobileSocketWiring } from '../mobile/mobile-socket-wiring'
import type { UnpairedDeviceAuthNotice } from '../mobile/unpaired-device-auth-throttle'
import type { BotShareDeviceStore } from './pairing/bot-share-device-store'
import type { AccountPhone, DeviceOrcaAccount, PairedDeviceTypist } from './pairing/device-entry'
import type { DeviceRegistry } from './pairing/device-registry'
import type { DirectPairingOffers } from './pairing/direct-pairing-offers'
import type { E2EEKeypair } from './pairing/e2ee-keypair'
import type {
  MobilePairingOffer,
  MobilePairingOfferArgs,
  MobileRelayPairingProvider,
  OrcaRuntimeRpcServerOptions
} from './runtime-rpc-pairing-types'
import { createRuntimeRpcParts, type RuntimeRpcParts } from './runtime-rpc-parts'

export type RuntimeRpcClientActivity = {
  openConnections: number
  requestsInFlight: number
  lastRequestAt: number
}

/** The runtime's RPC server: its public face, over the parts that listen, admit, pair and dispatch. */
export class OrcaRuntimeRpcServer implements BotShareDevices {
  protected readonly parts: RuntimeRpcParts
  private startEnded = false

  constructor(options: OrcaRuntimeRpcServerOptions) {
    const { runtime, userDataPath } = options
    this.parts = createRuntimeRpcParts(options)
    runtime.parts.events.mobileNotifications.configureDismissalStore(userDataPath)
    runtime.parts.host.setHasPairedRemoteClients(this.parts.identity.hasPairedRemoteClients)
    // Its share device store owns teammates' devices; the share list and connector reach them here.
    runtime.parts.host.botShareDevices = this
    this.parts.sharingCutoff.follow()
  }

  start(): Promise<void> {
    return this.parts.lifecycle.start().finally(() => {
      this.startEnded = true
    })
  }

  /** Whether a missing device list is final for now: it could not be loaded, or never will be. */
  pairedDevicesSettled(): boolean {
    return this.startEnded || this.getDeviceRegistry() !== null
  }

  stop(): Promise<void> {
    return this.parts.lifecycle.stop()
  }

  /** Opens a committed update candidate to clients and lets them discover it. */
  openCommittedAdmission(): void {
    if (this.parts.admission.openCandidate()) {
      this.parts.metadata.write()
      this.parts.metadata.watchOwnership()
    }
  }

  /** Refuses every later message undispatched; 4410 promises nothing unanswered ran, else 1012.
   *  Only the reason tells that no terminal is left: older desktops redial after a 1012. */
  fenceForIdleStop(terminalsGone: boolean): void {
    const clean = this.parts.admission.fenceForIdleStop()
    const idleReason = terminalsGone
      ? ORCAD_IDLE_STOP_TERMINALS_ENDED_REASON
      : ORCAD_IDLE_STOP_CLOSE_REASON
    this.parts.sockets.current?.closeAllConnections(
      clean ? ORCAD_IDLE_STOP_CLOSE_CODE : ORCAD_STOPPING_CLOSE_CODE,
      clean ? idleReason : ORCAD_STOPPING_CLOSE_REASON
    )
  }

  /** What a host's idle exit reads to know whether any client is still using this server. */
  readClientActivity(): RuntimeRpcClientActivity {
    return {
      // Passive watchers (keep-awake on a WSL host) must not hold the server and its distro up.
      openConnections: this.parts.sockets.current?.idleBlockingConnectionCount ?? 0,
      ...this.parts.admission.readRequestActivity()
    }
  }

  /** Why: test-only seam — runs one ownership check instead of waiting out the poll interval. */
  checkRuntimeMetadataOwnership(): Promise<void> {
    return this.parts.metadata.checkOwnership()
  }

  // Advertise addresses the widened listener will answer, not its current loopback bind.
  getNetworkExposureBindHost(): string {
    return this.parts.listener.exposureBindHost
  }

  // The host the listener answers on right now, before any widening; null until it starts.
  getBoundWebSocketHost(): string | null {
    return this.parts.listener.bound
  }

  getWebSocketEndpoint = (): string | null => this.parts.transports.webSocketEndpoint()

  ensureNetworkExposure(): Promise<void> {
    return this.parts.listener.ensureNetworkExposure()
  }

  getDeviceRegistry(): DeviceRegistry | null {
    return this.parts.identity.deviceRegistry
  }

  getBotShareDevices(): BotShareDeviceStore | null {
    return this.parts.identity.botShareDevices
  }

  getE2EEPublicKey(): string | null {
    return this.parts.identity.publicKeyB64
  }

  getE2EEKeypair(): E2EEKeypair | null {
    return this.parts.identity.e2eeKeypair
  }

  getMobileSocketWiring(): MobileSocketWiring | null {
    return this.parts.sockets.current
  }

  getRelayRevokeOutbox(): RelayRevokeOutbox {
    return this.parts.credentials.relayRevokes
  }

  getPushUnregisterOutbox(): PushUnregisterOutbox {
    return this.parts.credentials.pushUnregisters
  }

  setOnPushUnregisterQueued(callback: (() => void) | null): void {
    this.parts.credentials.setOnPushUnregisterQueued(callback)
  }

  setOnUnpairedDeviceAuthFailure(callback: UnpairedDeviceAuthNotice | null): void {
    this.parts.sockets.setOnUnpairedDeviceAuthFailure(callback)
  }

  setOnDesktopPairingNotification(
    callback: ((notification: DesktopPairingNotification) => void) | null
  ): void {
    this.parts.notices.setDesktopListener(callback)
  }

  setOnPairedDevicesChanged(callback: (() => void) | null): void {
    this.parts.notices.setPairedDevicesListener(callback)
  }

  setMobileRelayPairingProvider(provider: MobileRelayPairingProvider | null): void {
    this.parts.relayPairing.setProvider(provider)
  }

  setMobileRelayPairingProviderInstaller(install: (() => Promise<unknown>) | null): void {
    this.parts.relayPairing.setInstaller(install)
  }

  setMobileDesktopRelayHosts(hosts: MobileDesktopRelayHosts | null): void {
    this.parts.serverRelay.setHosts(hosts)
  }

  isRelayClientDevice(deviceId: string): boolean {
    return this.parts.relayBindings.isRelayClient(deviceId)
  }

  setRelayDeviceBinding(deviceId: string, binding: RelayDeviceBinding): Promise<boolean> {
    return this.parts.relayBindings.bind(deviceId, binding)
  }

  createPairingOffer(
    args: Parameters<DirectPairingOffers['create']>[0]
  ): ReturnType<DirectPairingOffers['create']> {
    return this.parts.directOffers.create(args)
  }

  createMobilePairingOffer(args: MobilePairingOfferArgs): Promise<MobilePairingOffer> {
    return this.parts.mobileOffers.create(args)
  }

  createAccountPhoneOffer(
    deviceName: string | undefined,
    pass: AccountPhone & { until: number }
  ): Promise<MobilePairingOffer> {
    return this.parts.mobileOffers.createForAccountPhone(deviceName, pass)
  }

  withTestRelayInvite<T extends { pairingUrl: string; deviceId: string }>(offer: T) {
    return this.parts.mobileOffers.withTestRelayInvite(offer)
  }

  discardPendingMobilePairingDevice(deviceId: string): void {
    this.parts.mobileOffers.discardPending(deviceId)
  }

  revokeMobileDevice(deviceId: string): Promise<{ revoked: boolean } & RemovedPhoneSignOut> {
    return this.parts.pairedDevices.revokePhone(deviceId)
  }

  revokeRuntimeAccess(deviceId: string): boolean {
    return this.parts.pairedDevices.revokeComputer(deviceId)
  }

  pairedDeviceName(deviceId: string): string | null {
    return this.parts.deviceNames.nameOf(deviceId)
  }

  pairedDeviceTypist(
    deviceId: string,
    connectionClaim?: DeviceOrcaAccount | null
  ): PairedDeviceTypist | null {
    return this.parts.deviceNames.typistOf(deviceId, connectionClaim)
  }

  endAccountPhones(removedSessionIds?: readonly string[]): void {
    this.parts.accountPhones.end(removedSessionIds)
  }

  forgetAccountPhones(keptAccount: string | null): void {
    this.parts.accountPhones.forget(keptAccount)
  }

  mintBotShareOffer(ask: Parameters<BotShareDevices['mintBotShareOffer']>[0]) {
    return this.parts.teammateDeviceOffers.mint(ask)
  }

  provisionBotSharePhone(parentDeviceId: string, params: BotShareProvisionPhoneParams) {
    return this.parts.teammateDeviceOffers.provisionPhone(parentDeviceId, params)
  }

  deliverBotShareHeldMessage(
    delivery: Extract<ConnectorDelivery, { kind: 'share_send' }>
  ): Promise<ConnectorDeliveryResult> {
    return this.parts.shareRequests.deliverHeldMessage(delivery)
  }

  revokeBotShareDevices(botId: string, accountId?: string): Promise<boolean> {
    return this.parts.teammateDevices.revoke(botId, accountId)
  }

  revokeBotSharePhone(parentDeviceId: string, deviceId: string): Promise<boolean> {
    return this.parts.teammateDevices.revokePhone(parentDeviceId, deviceId)
  }

  endTeammatePhones(sessionIds: readonly string[]): void {
    this.parts.teammateDevices.phones.end(sessionIds)
  }

  isOwnerDevice(deviceId: string): boolean {
    return this.parts.teammateDevices.isOwnerDevice(deviceId)
  }

  isOwnerMobileDevice(deviceId: string): boolean {
    return this.parts.teammateDevices.isOwnerMobileDevice(deviceId)
  }

  isPairingGone(deviceId: string): boolean {
    return this.parts.teammateDevices.isPairingGone(deviceId)
  }

  teammateOfDevice(deviceId: string): { botId: string; accountId: string } | null {
    return this.parts.teammateDevices.teammateOf(deviceId)
  }

  /** Each bot's teammates with a share device on it: who already accepted its share. */
  reachedAccounts(): ReadonlyMap<string, ReadonlySet<string>> {
    const reached = new Map<string, Set<string>>()
    const store = this.getBotShareDevices()
    for (const device of store?.list() ?? []) {
      if (store?.lookupDeviceKey(device.deviceId).kind !== 'found') {
        continue
      }
      const accounts = reached.get(device.botId) ?? new Set<string>()
      reached.set(device.botId, accounts.add(device.accountId))
    }
    return reached
  }
}
