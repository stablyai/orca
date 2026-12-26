import type { DeviceScope } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimePairingReach } from '../../../../../shared/remote-runtime/pairing/runtime-pairing-reach'
import type { RuntimeDeviceGrant } from '../../callers/rpc-method-permission'
import { mintTokenDevice } from './device-credential'
import type { DeviceEntry, PendingOfferOptions, TokenDeviceEntry } from './device-entry'
import { validGrants } from './device-registry-row-validation'
import type { DeviceRegistrySightings } from './device-registry-sightings'
import type { DeviceRegistryStore } from './device-registry-store'
import type { DeviceSessionTokens } from './device-session-tokens'
import {
  expiredPairingOffers,
  pendingPairingOffers,
  reusablePairingOffer,
  withoutExpiredUnboundOffers,
  withoutStaleUnreusableUnboundOffers
} from './pairing-offer-expiry'

/** Pairing offers: devices with a token nobody has signed in with yet. */
export class DeviceRegistryOffers {
  /** Offers made `separate`, this session: after a restart an unused one is any old offer. */
  private readonly separateOfferIds = new Set<string>()

  constructor(
    private readonly store: Pick<
      DeviceRegistryStore,
      'adoptExternalEdits' | 'devices' | 'getDevice' | 'replaceRow' | 'save' | 'saveOrLog'
    >,
    private readonly sessionTokens: Pick<
      DeviceSessionTokens,
      'drop' | 'get' | 'keep' | 'readableOffers'
    >,
    private readonly sightings: Pick<DeviceRegistrySightings, 'seenDeviceIds'>
  ) {}

  /** A paired client's offers only when `createdByDeviceId` is given; the owner's call sees every one
   *  but a `separate` offer. */
  listPendingDevices(scope: DeviceScope, createdByDeviceId?: string): DeviceEntry[] {
    const offers = pendingPairingOffers(
      this.store.devices,
      scope,
      this.sightings.seenDeviceIds
    ).filter((offer) => !this.separateOfferIds.has(offer.deviceId))
    return createdByDeviceId === undefined
      ? offers
      : offers.filter((offer) => offer.createdByDeviceId === createdByDeviceId)
  }

  listExpiredPairingOffers(scope: DeviceScope): DeviceEntry[] {
    return expiredPairingOffers(this.store.devices, this.sightings.seenDeviceIds).filter(
      (d) => d.scope === scope
    )
  }

  addDevice(
    name: string,
    scope: DeviceScope = 'mobile',
    pairingReach: RuntimePairingReach = 'network',
    grants: readonly RuntimeDeviceGrant[] = [],
    options: PendingOfferOptions = {}
  ): TokenDeviceEntry {
    return this.createAndPersistDevice(
      this.store.devices,
      name,
      scope,
      pairingReach,
      grants,
      options
    )
  }

  /** Coalesce re-advertisement onto one unused token so repeated QR requests cannot orphan credentials. */
  getOrCreatePendingDevice(
    name: string,
    scope: DeviceScope = 'mobile',
    pairingReach: RuntimePairingReach = 'network',
    grants: readonly RuntimeDeviceGrant[] = [],
    options: PendingOfferOptions = {}
  ): TokenDeviceEntry {
    // Never show a QR for an offer an admin removed on disk.
    this.store.adoptExternalEdits({ fresh: true })
    // Relay-bound rows leave through the caller's discard, which queues the cloud revoke first.
    const live = withoutExpiredUnboundOffers(this.store.devices, this.sightings.seenDeviceIds)
    if (live !== this.store.devices) {
      this.store.saveOrLog({}, 'prune expired pairing offers', this.store.devices, live)
    }
    // Reusing an unused network offer for a local CLI link would widen the listener on restart.
    const { offerTtlMs, createdByDeviceId } = options
    const reach = scope === 'runtime' && offerTtlMs === undefined ? pairingReach : undefined
    const existing = this.getPendingDevice(scope, offerTtlMs, grants, createdByDeviceId, reach)
    if (existing) {
      // Widen advertised reach, never narrow it and break an off-host link already handed out.
      const widen = pairingReach === 'network' && existing.pairingReach !== 'network'
      // Removed on disk meanwhile: mint a fresh offer rather than hand out a revoked one.
      const offered = widen ? this.setPairingReach(existing, 'network') : existing
      return offered ?? this.addDevice(name, scope, pairingReach, grants, options)
    }
    const retained = withoutStaleUnreusableUnboundOffers(
      this.store.devices,
      scope,
      this.sightings.seenDeviceIds,
      validGrants(grants, scope) ?? [],
      offerTtlMs,
      createdByDeviceId,
      (device) =>
        this.sessionTokens.get(device.deviceId) !== undefined || device.token !== undefined,
      reach
    )
    return this.createAndPersistDevice(retained, name, scope, pairingReach, grants, options)
  }

  /** Explicit QR regeneration revokes leaked unused offers; ordinary re-advertisement reuses them. */
  rotatePendingDevice(
    name: string,
    scope: DeviceScope = 'mobile',
    pairingReach: RuntimePairingReach = 'network',
    grants: readonly RuntimeDeviceGrant[] = [],
    options: PendingOfferOptions = {}
  ): TokenDeviceEntry {
    // Authentication marks seen before child sync, so pending runtime offers cannot have children.
    const pending = new Set<DeviceEntry>(this.listPendingDevices(scope, options.createdByDeviceId))
    this.sessionTokens.drop([...pending].map((d) => d.deviceId))
    const retained = this.store.devices.filter((d) => !pending.has(d))
    return this.createAndPersistDevice(retained, name, scope, pairingReach, grants, options)
  }

  /** The offer re-advertisement under `offerTtlMs` would reuse (only when its token is still in memory). */
  getPendingDevice(
    scope: DeviceScope = 'mobile',
    offerTtlMs?: number,
    grants: readonly RuntimeDeviceGrant[] = [],
    createdByDeviceId?: string,
    requiredReach?: RuntimePairingReach
  ): TokenDeviceEntry | null {
    this.store.adoptExternalEdits({ fresh: true })
    return reusablePairingOffer(
      this.sessionTokens.readableOffers(this.listPendingDevices(scope)),
      validGrants(grants, scope) ?? [],
      offerTtlMs,
      createdByDeviceId,
      requiredReach
    )
  }

  private createAndPersistDevice(
    existingDevices: DeviceEntry[],
    name: string,
    scope: DeviceScope,
    pairingReach: RuntimePairingReach,
    grants: readonly RuntimeDeviceGrant[],
    options: PendingOfferOptions
  ): TokenDeviceEntry {
    const entry = mintTokenDevice(name, scope, pairingReach, grants, options)
    const nextDevices = [...existingDevices, entry]
    // Credentials become valid only after durable persistence.
    this.store.save(nextDevices)
    this.sessionTokens.keep(entry.deviceId, entry.token)
    if (options.accountPhone) {
      this.separateOfferIds.add(entry.deviceId)
    }
    return { ...(this.store.getDevice(entry.deviceId) ?? entry), token: entry.token }
  }

  private setPairingReach(
    existing: TokenDeviceEntry,
    pairingReach: RuntimePairingReach
  ): TokenDeviceEntry | null {
    const updated: TokenDeviceEntry = { ...existing, pairingReach }
    return this.store.replaceRow(existing.deviceId, () => updated) ? updated : null
  }
}
