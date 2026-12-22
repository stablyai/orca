import type { MobilePairingConnectionMode } from '../../../../shared/remote-runtime/pairing/mobile-pairing-connection-mode'
import { withTestRelayInvite } from './pairing/runtime-relay-test-invite'
import { NETWORK_EXPOSURE_FAILED_GUIDANCE } from './pairing/network/network-exposure-guidance'
import { createOwnerPairingAdminContext } from './pairing/pairing-offer-requests'
import {
  hasPendingMobileOfferRequiringRotation,
  MOBILE_PAIRING_OFFER_TTL_MS
} from './pairing/pairing-offer-expiry'
import { sanitizeDeviceLabel } from '../../../../shared/remote-runtime/pairing/device-key-proof'
import {
  createDelegatedPhoneServerOffer,
  createPairedDesktopMobileOffer,
  listPairedDesktopMobileDevices,
  revokePairedDesktopMobileDevice
} from './pairing/delegated-phone-server-offers'
import { mayMintDelegatedDevices } from './pairing/delegated-mobile-devices'
import {
  mintAutomaticMobilePairingOffer,
  type AutomaticMobilePairingArgs
} from './pairing/mobile-pairing-offer-mint'
import type { AuthenticatedMobileSocket } from '../mobile/mobile-socket-wiring'
import type { AccountPhone, DeviceEntry } from './pairing/device-entry'
import type { RuntimePairingReach } from '../../../../shared/remote-runtime/pairing/runtime-pairing-reach'
import type { PairingAdminRpcContext, RpcContext } from '../core'
import { RuntimeRpcBotShareOffers } from './runtime-rpc-bot-share-offers'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import {
  DEVICE_REGISTRY_UNAVAILABLE_GUIDANCE,
  RELAY_PAIRING_REQUEST_SUPERSEDED,
  pairingUnavailable,
  type MobilePairingOffer,
  type MobilePairingOfferArgs,
  type PairingOfferUnavailable
} from './runtime-rpc-pairing-types'

// How long an automatic mint waits for an on-demand Relay install before reporting it missing.
const RELAY_PROVIDER_INSTALL_WAIT_MS = 15_000

export class RuntimeRpcMobilePairing extends RuntimeRpcBotShareOffers {
  protected override ownerPairingAdmin(): PairingAdminRpcContext {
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

  async createMobilePairingOffer(args: MobilePairingOfferArgs): Promise<MobilePairingOffer> {
    // Network pairing opts into LAN exposure before advertising a direct endpoint.
    try {
      if (args.exposure !== 'as-bound') {
        await this.ensureNetworkExposure()
      }
    } catch (error) {
      console.error(
        '[runtime] Network exposure failed while creating a mobile pairing offer:',
        error
      )
      return pairingUnavailable('network_exposure_failed', NETWORK_EXPOSURE_FAILED_GUIDANCE)
    }
    const reach = args.reach ?? 'network'
    const offerArgs = { ...args, reach }
    if (args.connectionMode === 'local-only') {
      this.mobilePairingOfferGeneration += 1
      return this.createMobilePairingOfferSerial(offerArgs, this.mobilePairingOfferGeneration)
    }
    const address = args.address ?? null
    const rotate = args.rotate === true
    const inFlight = this.mobileRelayPairingOfferInFlight
    if (
      inFlight?.generation === this.mobilePairingOfferGeneration &&
      inFlight.address === address &&
      inFlight.reach === reach &&
      inFlight.createdByDeviceId === args.createdByDeviceId &&
      (inFlight.rotate || !rotate)
    ) {
      return inFlight.request
    }
    // Why: every request that is not coalesced above supersedes the older one, rotating or not.
    const generation = ++this.mobilePairingOfferGeneration
    const request = this.mobileRelayPairingOfferQueue.then(() =>
      generation === this.mobilePairingOfferGeneration
        ? this.createMobilePairingOfferSerial(offerArgs, generation)
        : this.relayPairingRequestSuperseded()
    )
    this.mobileRelayPairingOfferQueue = request.then(
      () => undefined,
      () => undefined
    )
    this.mobileRelayPairingOfferInFlight = {
      generation,
      address,
      reach,
      rotate,
      createdByDeviceId: args.createdByDeviceId,
      request
    }
    void request.then(
      () => {
        if (this.mobileRelayPairingOfferInFlight?.request === request) {
          this.mobileRelayPairingOfferInFlight = null
        }
      },
      () => {
        if (this.mobileRelayPairingOfferInFlight?.request === request) {
          this.mobileRelayPairingOfferInFlight = null
        }
      }
    )
    return request
  }

  /** The code for one phone signed in to this account, over Relay only. It neither replaces nor waits
   *  for the QR on screen. */
  async createAccountPhoneOffer(
    deviceName: string | undefined,
    { until, ...accountPhone }: AccountPhone & { until: number }
  ): Promise<MobilePairingOffer> {
    this.discardExpiredMobileOffers()
    this.accountPhones.extend({ ...accountPhone, until })
    return await this.createAutomaticMobilePairingOffer(
      {
        name: sanitizeDeviceLabel(deviceName, `Mobile ${new Date().toLocaleDateString()}`),
        offerTtlMs: MOBILE_PAIRING_OFFER_TTL_MS,
        reach: 'relay',
        accountPhone
      },
      this.mobilePairingOfferGeneration
    )
  }

  /** Cuts off phones opened by sign-in: all until each shows its pass again, or removed sign-ins' for
   *  good. Cut off first, so a cleanup that fails keeps the row, not the access. */
  endAccountPhones(removedSessionIds?: readonly string[]): void {
    this.accountPhones.end(removedSessionIds)
    for (const device of removedSessionIds ? (this.deviceRegistry?.listDevices() ?? []) : []) {
      if (!device.forkedFrom && removedSessionIds?.includes(device.accountPhone?.sessionId ?? '')) {
        this.revokeDeviceEntry(device)
      }
    }
  }

  // Expired offers leave through discard so their Relay invites are revoked too.
  private discardExpiredMobileOffers(): void {
    for (const expired of this.deviceRegistry?.listExpiredPairingOffers('mobile') ?? []) {
      this.discardPendingMobilePairingDevice(expired.deviceId)
    }
  }

  protected async createMobilePairingOfferSerial(
    args: MobilePairingOfferArgs & { reach: RuntimePairingReach },
    generation: number
  ): Promise<MobilePairingOffer> {
    // Renderer input is untrusted; only explicit local-only may suppress Relay provisioning.
    const connectionMode = args.connectionMode === 'local-only' ? 'local-only' : 'automatic'
    this.discardExpiredMobileOffers()
    if (connectionMode === 'local-only') {
      return this.createLocalMobilePairingOffer(args)
    }
    return this.createAutomaticMobilePairingOffer(args, generation)
  }

  private queuePendingMobileRelayRevokes(createdByDeviceId?: string): boolean {
    for (const offer of this.deviceRegistry?.listPendingDevices('mobile', createdByDeviceId) ??
      []) {
      if (offer.relayBinding && !this.queueRelayDeviceRevoke(offer.relayBinding)) {
        return false
      }
    }
    return true
  }

  private createLocalMobilePairingOffer(
    args: MobilePairingOfferArgs & { reach: RuntimePairingReach }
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
      !this.queuePendingMobileRelayRevokes(args.createdByDeviceId)
    ) {
      return pairingUnavailable(
        'device_registry_unavailable',
        'Could not persist Relay cleanup before rotating the pairing code.'
      )
    }
    const direct = this.createPairingOffer({
      ...args,
      rotate: args.rotate || switchingPendingPolicy,
      scope: 'mobile'
    })
    if (!direct.available) {
      return direct
    }
    const createdNewPendingDevice = pending?.deviceId !== direct.deviceId
    if (!this.storeMobilePairingConnectionMode(direct.deviceId, 'local-only')) {
      if (createdNewPendingDevice) {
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
          args.accountPhone !== undefined || gen === this.mobilePairingOfferGeneration,
        getDeviceRegistry: () => this.deviceRegistry,
        getE2EEPublicKey: () => this.getE2EEPublicKey(),
        createDirectOffer: (directArgs) =>
          this.createPairingOffer({ ...directArgs, scope: 'mobile' }),
        storeConnectionMode: (deviceId, mode) =>
          this.storeMobilePairingConnectionMode(deviceId, mode),
        setRelayDeviceBinding: (deviceId, binding) => this.setRelayDeviceBinding(deviceId, binding),
        queuePendingRelayRevokes: (createdByDeviceId) =>
          this.queuePendingMobileRelayRevokes(createdByDeviceId),
        queueRelayDeviceRevoke: (binding) => this.queueRelayDeviceRevoke(binding),
        queueOrRetainRelayDeviceRevoke: (deviceId, binding) =>
          this.queueOrRetainRelayDeviceRevoke(deviceId, binding),
        discardPendingDevice: (deviceId) => this.discardPendingMobilePairingDevice(deviceId),
        superseded: () => this.relayPairingRequestSuperseded()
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
      provider: async () => {
        const install = this.mobileRelayPairingProviderInstaller
        if (!this.mobileRelayPairingProvider && install) {
          await withTimeout(install(), RELAY_PROVIDER_INSTALL_WAIT_MS, undefined)
        }
        return this.mobileRelayPairingProvider
      },
      bind: (deviceId, binding) => this.setRelayDeviceBinding(deviceId, binding),
      retain: (deviceId, binding) => this.queueOrRetainRelayDeviceRevoke(deviceId, binding)
    })
  }

  protected relayPairingRequestSuperseded(): PairingOfferUnavailable {
    return RELAY_PAIRING_REQUEST_SUPERSEDED
  }

  /** Drop a never-scanned mobile pending credential after a failed Anywhere mint. */
  discardPendingMobilePairingDevice(deviceId: string): void {
    const device = this.deviceRegistry?.getDevice(deviceId)
    if (!device || device.scope !== 'mobile' || device.lastSeenAt !== 0) {
      return
    }
    if (device.relayBinding && !this.queueRelayDeviceRevoke(device.relayBinding)) {
      return
    }
    try {
      this.deviceRegistry?.removeDevice(deviceId)
    } catch (error) {
      console.error('[runtime] Failed to drop an unused mobile pairing credential:', error)
    }
  }
}
