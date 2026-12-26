import type { MobilePairingConnectionMode } from '../../../../shared/remote-runtime/pairing/mobile-pairing-connection-mode'
import { withTestRelayInvite } from './pairing/runtime-relay-test-invite'
import { NETWORK_EXPOSURE_FAILED_GUIDANCE } from './pairing/network/network-exposure-guidance'
import {
  hasPendingMobileOfferRequiringRotation,
  MOBILE_PAIRING_OFFER_TTL_MS
} from './pairing/pairing-offer-expiry'
import { sanitizeDeviceLabel } from '../../../../shared/remote-runtime/pairing/device-key-proof'
import {
  mintAutomaticMobilePairingOffer,
  type AutomaticMobilePairingArgs,
  type AutomaticMobilePairingHost
} from './pairing/mobile-pairing-offer-mint'
import type { RuntimePairingReach } from '../../../../shared/remote-runtime/pairing/runtime-pairing-reach'
import type { AccountPhone } from './pairing/device-entry'
import type { RelayDeviceBinding } from '../../mobile-cloud-relay/pairing/relay-revoke-outbox'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import {
  DEVICE_REGISTRY_UNAVAILABLE_GUIDANCE,
  RELAY_PAIRING_REQUEST_SUPERSEDED,
  pairingUnavailable,
  type MobilePairingOffer,
  type MobilePairingOfferArgs,
  type MobileRelayPairingOfferInFlight
} from './runtime-rpc-pairing-types'

// How long an automatic mint waits for an on-demand Relay install before reporting it missing.
const RELAY_PROVIDER_INSTALL_WAIT_MS = 15_000

type MobilePairingOffersHost = Pick<
  AutomaticMobilePairingHost,
  | 'validatePrerequisites'
  | 'getRelayProvider'
  | 'getDeviceRegistry'
  | 'getE2EEPublicKey'
  | 'createDirectOffer'
  | 'setRelayDeviceBinding'
  | 'queueRelayDeviceRevoke'
> & {
  getRelayProviderInstaller: () => AutomaticMobilePairingHost['installRelayProvider']
  ensureNetworkExposure: () => Promise<void>
  /** Counts the pass an account phone proved, so it may connect until then. */
  extendAccountPhone: (pass: { sessionId: string; until: number }) => void
}

/** The phone pairing offers this host shows, one Relay mint at a time. */
export class MobilePairingOffers {
  private queue: Promise<void> = Promise.resolve()
  private inFlight: MobileRelayPairingOfferInFlight | null = null
  private generation = 0

  constructor(private readonly host: MobilePairingOffersHost) {}

  async create(args: MobilePairingOfferArgs): Promise<MobilePairingOffer> {
    // Network pairing opts into LAN exposure before advertising a direct endpoint.
    try {
      if (args.exposure !== 'as-bound') {
        await this.host.ensureNetworkExposure()
      }
    } catch (error) {
      console.error(
        '[runtime] Network exposure failed while creating a mobile pairing offer:',
        error
      )
      return pairingUnavailable('network_exposure_failed', NETWORK_EXPOSURE_FAILED_GUIDANCE)
    }
    if (args.isCurrent?.() === false) {
      return RELAY_PAIRING_REQUEST_SUPERSEDED
    }
    const reach = args.reach ?? 'network'
    const offerArgs = { ...args, reach }
    if (args.connectionMode === 'local-only') {
      this.generation += 1
      return this.createSerial(offerArgs, this.generation)
    }
    const address = args.address ?? null
    const rotate = args.rotate === true
    const inFlight = this.inFlight
    if (
      inFlight?.generation === this.generation &&
      inFlight.address === address &&
      inFlight.reach === reach &&
      inFlight.createdByDeviceId === args.createdByDeviceId &&
      (inFlight.rotate || (!rotate && args.rotateFromDeviceId == null))
    ) {
      return inFlight.request
    }
    // Why: every request that is not coalesced above supersedes the older one, rotating or not.
    const generation = ++this.generation
    const request = this.queue.then(() =>
      generation === this.generation
        ? this.createSerial(offerArgs, generation)
        : RELAY_PAIRING_REQUEST_SUPERSEDED
    )
    this.queue = request.then(
      () => undefined,
      () => undefined
    )
    this.inFlight = {
      generation,
      address,
      reach,
      rotate,
      createdByDeviceId: args.createdByDeviceId,
      request
    }
    void request.then(
      () => {
        if (this.inFlight?.request === request) {
          this.inFlight = null
        }
      },
      () => {
        if (this.inFlight?.request === request) {
          this.inFlight = null
        }
      }
    )
    return request
  }

  /** The code for one phone signed in to this account, over Relay only. It neither replaces nor waits
   *  for the QR on screen. */
  async createForAccountPhone(
    deviceName: string | undefined,
    { until, ...accountPhone }: AccountPhone & { until: number }
  ): Promise<MobilePairingOffer> {
    this.discardExpired()
    this.host.extendAccountPhone({ ...accountPhone, until })
    return await this.createAutomatic(
      {
        name: sanitizeDeviceLabel(deviceName, `Mobile ${new Date().toLocaleDateString()}`),
        offerTtlMs: MOBILE_PAIRING_OFFER_TTL_MS,
        reach: 'relay',
        accountPhone
      },
      this.generation
    )
  }

  // Expired offers leave through discard so their Relay invites are revoked too.
  private discardExpired(): void {
    for (const expired of this.host.getDeviceRegistry()?.listExpiredPairingOffers('mobile') ?? []) {
      this.discardPending(expired.deviceId)
    }
  }

  private async createSerial(
    args: MobilePairingOfferArgs & { reach: RuntimePairingReach },
    generation: number
  ): Promise<MobilePairingOffer> {
    // Renderer input is untrusted; only explicit local-only may suppress Relay provisioning.
    const connectionMode = args.connectionMode === 'local-only' ? 'local-only' : 'automatic'
    this.discardExpired()
    if (connectionMode === 'local-only') {
      return this.createLocal(args)
    }
    return this.createAutomatic(args, generation)
  }

  private queuePendingRelayRevokes(createdByDeviceId?: string): boolean {
    for (const offer of this.host
      .getDeviceRegistry()
      ?.listPendingDevices('mobile', createdByDeviceId) ?? []) {
      if (offer.relayBinding && !this.host.queueRelayDeviceRevoke(offer.relayBinding)) {
        return false
      }
    }
    return true
  }

  private createLocal(
    args: MobilePairingOfferArgs & { reach: RuntimePairingReach }
  ): MobilePairingOffer {
    const registry = this.host.getDeviceRegistry()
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
    const rotate =
      args.rotate ||
      switchingPendingPolicy ||
      (pending != null && pending.deviceId === args.rotateFromDeviceId)
    if (rotate && pendingOffers.some((offer) => offer.relayBinding)) {
      // An invalid replacement must leave the current Relay invite usable.
      const prerequisites = this.host.validatePrerequisites(args)
      if (!prerequisites.available) {
        return prerequisites
      }
      if (!this.queuePendingRelayRevokes(args.createdByDeviceId)) {
        return pairingUnavailable(
          'device_registry_unavailable',
          'Could not persist Relay cleanup before rotating the pairing code.'
        )
      }
    }
    const direct = this.host.createDirectOffer({ ...args, rotate })
    if (!direct.available) {
      return direct
    }
    const createdNewPendingDevice = pending?.deviceId !== direct.deviceId
    if (!this.storeConnectionMode(direct.deviceId, 'local-only')) {
      if (createdNewPendingDevice) {
        this.discardPending(direct.deviceId)
      }
      return pairingUnavailable('device_registry_unavailable', DEVICE_REGISTRY_UNAVAILABLE_GUIDANCE)
    }
    return { ...direct, connectionMode: 'local-only' }
  }

  private createAutomatic(
    args: AutomaticMobilePairingArgs,
    generation: number
  ): Promise<MobilePairingOffer> {
    return mintAutomaticMobilePairingOffer(
      {
        ...this.host,
        installRelayProvider: this.host.getRelayProviderInstaller(),
        isGenerationCurrent: (gen) => args.accountPhone !== undefined || gen === this.generation,
        storeConnectionMode: (deviceId, mode) => this.storeConnectionMode(deviceId, mode),
        queuePendingRelayRevokes: (createdByDeviceId) =>
          this.queuePendingRelayRevokes(createdByDeviceId),
        queueOrRetainRelayDeviceRevoke: (deviceId, binding) =>
          this.queueOrRetainRelayDeviceRevoke(deviceId, binding),
        discardPendingDevice: (deviceId) => this.discardPending(deviceId),
        superseded: () => RELAY_PAIRING_REQUEST_SUPERSEDED
      },
      args,
      generation
    )
  }

  private storeConnectionMode(
    deviceId: string,
    connectionMode: MobilePairingConnectionMode
  ): boolean {
    try {
      return (
        this.host.getDeviceRegistry()?.setMobilePairingConnectionMode(deviceId, connectionMode) ??
        false
      )
    } catch (error) {
      console.error('[runtime] Failed to persist the pairing connection mode:', error)
      return false
    }
  }

  /** Test-only, dev builds (runtime-relay-endpoint.ts): a paired-desktop offer with a Relay invite. */
  withTestRelayInvite<T extends { pairingUrl: string; deviceId: string }>(offer: T) {
    return withTestRelayInvite(offer, {
      provider: async () => {
        const install = this.host.getRelayProviderInstaller()
        if (!this.host.getRelayProvider() && install) {
          await withTimeout(install(), RELAY_PROVIDER_INSTALL_WAIT_MS, undefined)
        }
        return this.host.getRelayProvider()
      },
      bind: this.host.setRelayDeviceBinding,
      retain: (deviceId, binding) => this.queueOrRetainRelayDeviceRevoke(deviceId, binding)
    })
  }

  /** Drop a never-scanned mobile pending credential after a failed Anywhere mint. */
  discardPending(deviceId: string): void {
    const device = this.host.getDeviceRegistry()?.getDevice(deviceId)
    if (!device || device.scope !== 'mobile' || device.lastSeenAt !== 0) {
      return
    }
    if (device.relayBinding && !this.host.queueRelayDeviceRevoke(device.relayBinding)) {
      return
    }
    try {
      this.host.getDeviceRegistry()?.removeDevice(deviceId)
    } catch (error) {
      console.error('[runtime] Failed to drop an unused mobile pairing credential:', error)
    }
  }

  private queueOrRetainRelayDeviceRevoke(deviceId: string, binding: RelayDeviceBinding): void {
    if (!this.host.queueRelayDeviceRevoke(binding)) {
      try {
        this.host.getDeviceRegistry()?.setRelayBinding(deviceId, binding)
      } catch (error) {
        console.error('[runtime] Failed to retain an unrevoked Relay binding:', error)
      }
    }
  }
}
