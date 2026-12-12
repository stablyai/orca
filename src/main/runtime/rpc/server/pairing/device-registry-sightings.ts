import { withDeviceSighting, type DeviceSightingFraming } from './device-sighting'
import { DeviceRegistryStore } from './device-registry-store'
import type { DeviceEntry } from './device-entry'
import type { DeviceScope } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { MobilePairingConnectionMode } from '../../../../../shared/remote-runtime/pairing/mobile-pairing-connection-mode'
import {
  expiredPairingOffers,
  hasPendingMobileOfferRequiringRotation,
  pendingPairingOffers
} from './pairing-offer-expiry'
import type { NetworkSourceClass } from '../../transports/websocket/source-admission/network-source-class'
import {
  sameMobileDeviceIdentity,
  type MobileDeviceIdentity
} from '../../../../../shared/remote-runtime/pairing/mobile-device-identity-contract'
import { sanitizeDeviceLabel } from '../../../../../shared/remote-runtime/pairing/device-key-proof'
import { mobileDeviceLabelSpecificity } from '../../../../../shared/remote-runtime/pairing/mobile-device-label'

// Coalesce reconnect bookkeeping: each Windows save otherwise spawns synchronous ACL PowerShell twice.
const LAST_SEEN_FLUSH_DELAY_MS = 250
// Unpersisted, a restart would refuse and prune a signed-in row as an expired unused offer.
const FIRST_SIGHTING_RETRY_MS = 60_000

/** Device sightings: last-seen bookkeeping, persisted inline on a first sighting and coalesced after. */
export class DeviceRegistrySightings extends DeviceRegistryStore {
  /** First sightings this session, kept even when their persist failed. */
  protected readonly seenDeviceIds = new Set<string>()
  private readonly pendingFirstPairingNotifications = new Set<string>()

  /** A paired client's offers only when `createdByDeviceId` is given; the owner's call sees every one. */
  listPendingDevices(scope: DeviceScope, createdByDeviceId?: string): DeviceEntry[] {
    const offers = pendingPairingOffers(this.devices, scope, this.seenDeviceIds)
    return createdByDeviceId === undefined
      ? offers
      : offers.filter((offer) => offer.createdByDeviceId === createdByDeviceId)
  }

  /** A phone's claimed model and app build, sent on each connect; display only, the name is left alone. */
  setMobileIdentity(deviceId: string, identity: MobileDeviceIdentity): boolean {
    const current = this.getDevice(deviceId)
    if (current?.scope !== 'mobile') {
      return false
    }
    if (sameMobileDeviceIdentity(current.mobileIdentity, identity)) {
      return true
    }
    return this.replaceRow(deviceId, (device) => ({ ...device, mobileIdentity: identity }))
  }

  listExpiredPairingOffers(scope: DeviceScope): DeviceEntry[] {
    return expiredPairingOffers(this.devices, this.seenDeviceIds).filter((d) => d.scope === scope)
  }

  hasPendingMobileOfferRequiringRotation(
    connectionMode: MobilePairingConnectionMode,
    hasReusablePending: boolean,
    createdByDeviceId?: string
  ): boolean {
    return hasPendingMobileOfferRequiringRotation(
      this.listPendingDevices('mobile', createdByDeviceId),
      connectionMode,
      hasReusablePending
    )
  }

  updateLastSeen(
    deviceId: string,
    sourceClass?: NetworkSourceClass,
    framing?: DeviceSightingFraming
  ): void {
    // Persist first sighting inline or rotation could delete a paired row still pending on disk.
    this.seenDeviceIds.add(deviceId)
    const current = this.devices.find((d) => d.deviceId === deviceId)
    if (current && current.parentDeviceId === undefined) {
      this.sessionTokens.delete(deviceId)
    }
    const seenAt = Date.now()
    const sight = ({ offerExpiresAt: _paired, ...device }: DeviceEntry): DeviceEntry => {
      const firstSighting =
        device.ticket === true && device.lastSeenAt === 0
          ? { ...device, ticketFirstSeenAt: seenAt }
          : device
      return withDeviceSighting(seen(firstSighting, seenAt, sourceClass), seenAt, framing)
    }
    try {
      this.replaceRow(deviceId, sight)
    } catch (error) {
      // Keep the sighting in memory so any later save writes it, and retry until one lands.
      this.devices = this.devices.map((d) => (d.deviceId === deviceId ? sight(d) : d))
      this.deferredRetryPending = true
      this.scheduleLastSeenFlush(FIRST_SIGHTING_RETRY_MS)
      throw error
    }
  }

  /** Defer repeat sightings to avoid synchronous Windows ACL saves during E2EE auth.
   * First sighting must persist inline so pending-offer rotation cannot revoke a paired device.
   * Returns the newly paired primary row when it transitions from never-seen (lastSeenAt === 0). */
  updateLastSeenDeferred(
    deviceId: string,
    sourceClass?: NetworkSourceClass,
    framing?: DeviceSightingFraming
  ): DeviceEntry | null {
    const existing = this.devices.find((d) => d.deviceId === deviceId)
    if (!existing) {
      return null
    }
    const isPrimary =
      existing.parentDeviceId === undefined &&
      existing.forkedFrom === undefined &&
      existing.ephemeral !== true
    if (existing.lastSeenAt === 0) {
      if (isPrimary) {
        this.pendingFirstPairingNotifications.add(deviceId)
      }
      this.updateLastSeen(deviceId, sourceClass, framing)
      return this.pendingFirstPairingNotifications.delete(deviceId) ? existing : null
    }
    const seenAt = Date.now()
    this.devices = this.devices.map((device) =>
      device === existing
        ? withDeviceSighting(seen(device, seenAt, sourceClass), seenAt, framing)
        : device
    )
    this.scheduleLastSeenFlush(LAST_SEEN_FLUSH_DELAY_MS)
    return this.pendingFirstPairingNotifications.delete(deviceId) ? existing : null
  }

  /** Upgrade a generic/date-based mobile label in memory and coalesce disk persistence with deferred sightings. */
  refreshMobileDeviceLabel(deviceId: string, label: unknown): boolean {
    const current = this.getDevice(deviceId)
    const nextName = current ? upgradedMobileDeviceLabel(current, label) : null
    if (!nextName) {
      return false
    }
    this.devices = this.devices.map((device) =>
      device.deviceId === deviceId ? { ...device, name: nextName } : device
    )
    this.deferredRetryPending = true
    this.scheduleLastSeenFlush(LAST_SEEN_FLUSH_DELAY_MS)
    this.publishPairedDevicesChange(this.devices)
    return true
  }

  private scheduleLastSeenFlush(delayMs: number): void {
    if (!this.pendingLastSeenFlush) {
      this.pendingLastSeenFlush = setTimeout(() => this.flushPendingLastSeen(), delayMs)
      this.pendingLastSeenFlush.unref?.()
    }
  }

  flushPendingLastSeen(): void {
    if (!this.pendingLastSeenFlush) {
      return
    }
    this.cancelPendingLastSeenFlush()
    // Failed bookkeeping must not terminate the runtime.
    try {
      this.devices = this.save(this.devices)
    } catch (error) {
      console.error('[runtime] Failed to persist device lastSeen:', error)
      if (this.deferredRetryPending) {
        this.scheduleLastSeenFlush(FIRST_SIGHTING_RETRY_MS)
      }
    }
  }
}

function upgradedMobileDeviceLabel(device: DeviceEntry, label: unknown): string | null {
  if (
    device.scope !== 'mobile' ||
    device.credentialKind !== 'device-key' ||
    device.parentDeviceId !== undefined ||
    device.ephemeral === true
  ) {
    return null
  }
  const name = sanitizeDeviceLabel(label, device.name)
  return name !== device.name &&
    mobileDeviceLabelSpecificity(name) > mobileDeviceLabelSpecificity(device.name)
    ? name
    : null
}

function seen(device: DeviceEntry, seenAt: number, sourceClass?: NetworkSourceClass): DeviceEntry {
  return { ...device, lastSeenAt: seenAt, ...(sourceClass ? { lastSourceClass: sourceClass } : {}) }
}
