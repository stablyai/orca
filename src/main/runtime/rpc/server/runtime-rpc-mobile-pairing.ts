import type { MobilePairingConnectionMode } from '../../../../shared/remote-runtime/pairing/mobile-pairing-connection-mode'
import { withTestRelayInvite } from './pairing/runtime-relay-test-invite'
import { NETWORK_EXPOSURE_FAILED_GUIDANCE } from './pairing/network/network-exposure-guidance'
import {
  canJoinMobileRequest,
  createOwnerPairingAdminContext,
  resolveMobilePairingAddress
} from './pairing/pairing-offer-requests'
import { hasPendingMobileOfferRequiringRotation } from './pairing/pairing-offer-expiry'
import {
  createDelegatedPhoneServerOffer,
  createPairedDesktopMobileOffer,
  listPairedDesktopMobileDevices,
  resolveChainedMobileAddress,
  revokePairedDesktopMobileDevice
} from './pairing/delegated-phone-server-offers'
import { mayMintDelegatedDevices } from './pairing/delegated-mobile-devices'
import {
  mintAutomaticMobilePairingOffer,
  type AutomaticMobilePairingArgs
} from './pairing/mobile-pairing-offer-mint'
import type { AuthenticatedMobileSocket } from '../mobile/mobile-socket-wiring'
import type { DeviceEntry } from './pairing/device-entry'
import type { RuntimePairingReach } from '../../../../shared/remote-runtime/pairing/runtime-pairing-reach'
import type { PairingAdminRpcContext, RpcContext } from '../core'
import { RuntimeRpcBotShareOffers } from './runtime-rpc-bot-share-offers'
import {
  DEVICE_REGISTRY_UNAVAILABLE_GUIDANCE,
  RELAY_PAIRING_REQUEST_SUPERSEDED,
  pairingUnavailable,
  type MobilePairingOffer,
  type MobilePairingOfferArgs
} from './runtime-rpc-pairing-types'

export class RuntimeRpcMobilePairing extends RuntimeRpcBotShareOffers {
  ownerPairingAdmin(): PairingAdminRpcContext {
    return createOwnerPairingAdminContext({
      server: this,
      listDevices: () => this.listPairingDevices(),
      revokeDevice: (deviceId) => this.revokePairingDevice(deviceId),
      setOriginClientInstance: (deviceId, id) =>
        this.deviceRegistry?.setOriginClientInstance(deviceId, id),
      onOfferCreated: (notification) => this.emitDesktopPairingNotification(notification)
    })
  }

  protected override delegatedPhoneServerOffers(
    device: DeviceEntry
  ): RpcContext['delegatedPhoneServerOffers'] {
    // Only a phone a paired desktop relays here; its own pairings chain to that row.
    if (device.scope !== 'mobile' || !device.parentDeviceId) {
      return undefined
    }
    return { create: (params) => createDelegatedPhoneServerOffer(this, device, params) }
  }

  protected override pairedDesktopMobileOffers(
    device: DeviceEntry,
    authenticatedSocket: AuthenticatedMobileSocket | undefined
  ): RpcContext['pairedDesktopMobileOffers'] {
    // A top-level runtime pairing, a browser's included: the phone's scope is narrower than the
    // caller's and goes when the caller is revoked. Never a phone, session-only key or relayed child.
    if (!mayMintDelegatedDevices(device)) {
      return undefined
    }
    const originClientInstanceId = authenticatedSocket
      ? this.declaredDesktopClients.instanceOf(authenticatedSocket.connectionId)
      : undefined
    return {
      create: (params) =>
        createPairedDesktopMobileOffer(this, device, params, undefined, originClientInstanceId),
      listMobile: () => listPairedDesktopMobileDevices(this.readPairingDevices(), device.deviceId),
      revokeMobile: (deviceId) =>
        revokePairedDesktopMobileDevice(this.readPairingDevices(), device.deviceId, deviceId, (d) =>
          this.revokeDeviceEntry(d)
        )
    }
  }

  createMobilePairingOffer(args: MobilePairingOfferArgs): Promise<MobilePairingOffer> {
    const inFlight = this.mobileRelayPairingOfferInFlight
    if (inFlight && canJoinMobileRequest(inFlight.args, args)) {
      return inFlight.request
    }
    // Order by user choice, before address lookup, listener recovery or an asynchronous mint.
    const generation = ++this.mobilePairingOfferGeneration
    const request = this.prepareMobilePairingOffer(args, generation)
    this.mobileRelayPairingOfferInFlight = { generation, args, request }
    const clear = () => {
      if (this.mobileRelayPairingOfferInFlight?.generation === generation) {
        this.mobileRelayPairingOfferInFlight = null
      }
    }
    void request.then(clear, clear)
    return request
  }

  private async prepareMobilePairingOffer(
    input: MobilePairingOfferArgs,
    generation: number
  ): Promise<MobilePairingOffer> {
    const session = this.capturePairingSession()
    const current = () => session() && generation === this.mobilePairingOfferGeneration
    const args = input.chained
      ? await resolveChainedMobileAddress(this.getBoundWebSocketHost(), input)
      : input.defaultRoute
        ? await resolveMobilePairingAddress(this, input)
        : input
    if (!current()) {
      return RELAY_PAIRING_REQUEST_SUPERSEDED
    }
    if ('available' in args) {
      return args
    }
    try {
      await (args.exposure === 'as-bound'
        ? this.ensurePairingListener()
        : this.ensureNetworkExposure(current))
    } catch (error) {
      if (!current()) {
        return RELAY_PAIRING_REQUEST_SUPERSEDED
      }
      console.error(
        '[runtime] Network exposure failed while creating a mobile pairing offer:',
        error
      )
      return pairingUnavailable('network_exposure_failed', NETWORK_EXPOSURE_FAILED_GUIDANCE)
    }
    const mint = () =>
      current() ? this.mintMobileOffer(args, generation) : RELAY_PAIRING_REQUEST_SUPERSEDED
    if (args.connectionMode === 'local-only') {
      return mint()
    }
    const request = this.mobileRelayPairingOfferQueue.then(mint)
    this.mobileRelayPairingOfferQueue = request.then(
      () => undefined,
      () => undefined
    )
    return request
  }

  private async mintMobileOffer(
    args: MobilePairingOfferArgs,
    generation: number
  ): Promise<MobilePairingOffer> {
    const offer = { ...args, reach: args.reach ?? 'network' }
    // Expired offers leave through discard so their Relay invites are revoked too.
    for (const expired of this.deviceRegistry?.listExpiredPairingOffers('mobile') ?? []) {
      this.discardPendingMobilePairingDevice(expired.deviceId)
    }
    if (generation !== this.mobilePairingOfferGeneration) {
      return RELAY_PAIRING_REQUEST_SUPERSEDED
    }
    if (args.connectionMode === 'local-only') {
      return this.createLocalMobilePairingOffer(offer, generation)
    }
    const registry = this.deviceRegistry
    const provider = this.mobileRelayPairingProvider
    const result = await this.createAutomaticMobilePairingOffer(offer, generation)
    if (result.available) {
      return args.chained && !args.address ? { ...result, endpoint: null } : result
    }
    if (
      args.chained !== 'delegated-phone' ||
      !args.address ||
      result.relayFailure?.code === 'relay_request_superseded'
    ) {
      return result
    }
    if (
      !this.local.pairingAllowed ||
      generation !== this.mobilePairingOfferGeneration ||
      registry !== this.deviceRegistry ||
      (provider && provider !== this.mobileRelayPairingProvider)
    ) {
      return RELAY_PAIRING_REQUEST_SUPERSEDED
    }
    return this.createLocalMobilePairingOffer(
      { ...offer, connectionMode: 'local-only' },
      generation
    )
  }

  private retirePendingMobileOffers(filter: {
    createdByDeviceId?: string
    deviceId?: string
  }): boolean {
    const registry = this.deviceRegistry
    try {
      const pending = registry?.retirePendingMobileOffers(filter) ?? []
      for (const offer of pending) {
        if (offer.relayBinding && !this.queueRelayDeviceRevoke(offer.relayBinding)) {
          return false
        }
      }
      if (filter.deviceId !== undefined && pending.length) {
        registry?.removePendingMobileDevice(filter.deviceId)
      }
      return true
    } catch (error) {
      console.error('[runtime] Failed to retire an unused mobile credential:', error)
      return false
    }
  }

  private createLocalMobilePairingOffer(
    args: MobilePairingOfferArgs & { reach: RuntimePairingReach },
    generation: number
  ): MobilePairingOffer {
    const registry = this.deviceRegistry
    const pending = registry?.getPendingDevice(
      'mobile',
      args.offerTtlMs,
      [],
      args.createdByDeviceId
    )
    const pendingOffers = registry?.listPendingDevices('mobile', args.createdByDeviceId) ?? []
    const switchingPendingPolicy = hasPendingMobileOfferRequiringRotation(pendingOffers, {
      connectionMode: 'local-only',
      hasReusablePending: pending != null,
      reach: args.reach,
      createdByDeviceId: args.createdByDeviceId
    })
    if (
      (args.rotate || switchingPendingPolicy) &&
      !this.retirePendingMobileOffers({ createdByDeviceId: args.createdByDeviceId })
    ) {
      return pairingUnavailable(
        'device_registry_unavailable',
        'Could not persist Relay cleanup before rotating the pairing code.'
      )
    }
    if (generation !== this.mobilePairingOfferGeneration) {
      return RELAY_PAIRING_REQUEST_SUPERSEDED
    }
    const direct = this.createPairingOffer({
      ...args,
      rotate: args.rotate || switchingPendingPolicy,
      scope: 'mobile'
    })
    if (!direct.available) {
      return direct
    }
    if (!this.storeMobilePairingConnectionMode(direct.deviceId, 'local-only')) {
      if (pending?.deviceId !== direct.deviceId) {
        this.discardPendingMobilePairingDevice(direct.deviceId)
      }
      return pairingUnavailable('device_registry_unavailable', DEVICE_REGISTRY_UNAVAILABLE_GUIDANCE)
    }
    return { ...direct, connectionMode: 'local-only' }
  }

  private createAutomaticMobilePairingOffer(
    args: AutomaticMobilePairingArgs,
    generation: number
  ): Promise<MobilePairingOffer> {
    return mintAutomaticMobilePairingOffer(
      {
        validatePrerequisites: (prereqArgs) => this.validatePairingOfferPrerequisites(prereqArgs),
        getRelayProvider: () => this.mobileRelayPairingProvider,
        installRelayProvider: this.mobileRelayPairingProviderInstaller,
        isGenerationCurrent: (gen) =>
          this.local.pairingAllowed && gen === this.mobilePairingOfferGeneration,
        getDeviceRegistry: () => this.deviceRegistry,
        getE2EEPublicKey: () => this.getE2EEPublicKey(),
        createDirectOffer: (directArgs) =>
          this.createPairingOffer({ ...directArgs, scope: 'mobile' }),
        storeConnectionMode: (deviceId, mode) =>
          this.storeMobilePairingConnectionMode(deviceId, mode),
        setRelayDeviceBinding: (deviceId, binding) => this.setRelayDeviceBinding(deviceId, binding),
        queuePendingRelayRevokes: (createdByDeviceId) =>
          this.retirePendingMobileOffers({ createdByDeviceId }),
        queueRelayDeviceRevoke: (binding) => this.queueRelayDeviceRevokeWithRetry(binding),
        superseded: () => RELAY_PAIRING_REQUEST_SUPERSEDED
      },
      args,
      generation
    )
  }

  private storeMobilePairingConnectionMode(
    deviceId: string,
    connectionMode: MobilePairingConnectionMode
  ): boolean {
    try {
      return this.deviceRegistry?.setMobilePairingConnectionMode(deviceId, connectionMode) ?? false
    } catch (error) {
      console.error('[runtime] Failed to persist the pairing connection mode:', error)
      return false
    }
  }

  /** Test-only, dev builds (runtime-relay-endpoint.ts): a paired-desktop offer with a Relay invite. */
  withTestRelayInvite<T extends { pairingUrl: string; deviceId: string }>(offer: T) {
    return withTestRelayInvite(offer, {
      provider: () => this.ensureRelayPairingProvider(),
      bind: (deviceId, binding) => this.setRelayDeviceBinding(deviceId, binding),
      retain: (deviceId, binding) => this.queueOrRetainRelayDeviceRevoke(deviceId, binding)
    })
  }

  /** Drop a never-scanned mobile pending credential after a failed Anywhere mint. */
  discardPendingMobilePairingDevice(deviceId: string): void {
    this.retirePendingMobileOffers({ deviceId })
  }
}
