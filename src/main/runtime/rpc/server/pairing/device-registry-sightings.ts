import { usesLegacyE2EE, withDeviceSighting, type DeviceSightingFraming } from './device-sighting'
import type { DeviceRegistryStore } from './device-registry-store'
import type { DeviceSessionTokens } from './device-session-tokens'
import type { DeviceSightingFlush } from './device-sighting-flush'
import type { PairedDeviceNotices } from './paired-device-notices'
import type { UnsavedDeviceChanges } from './unsaved-device-changes'
import type { DeviceEntry } from './device-entry'
import type { NetworkSourceClass } from '../../transports/websocket/source-admission/network-source-class'
import {
  sameMobileDeviceIdentity,
  type MobileDeviceIdentity
} from '../../../../../shared/remote-runtime/pairing/mobile-device-identity-contract'
import { sanitizeDeviceLabel } from '../../../../../shared/remote-runtime/pairing/device-key-proof'
import { mobileDeviceLabelSpecificity } from '../../../../../shared/remote-runtime/pairing/mobile-device-label'

/** Device sightings: last-seen bookkeeping, written inline on a first sighting and left to the flush after. */
export class DeviceRegistrySightings {
  /** First sightings this session, kept even when their persist failed. */
  private readonly seen = new Set<string>()
  private readonly pendingFirstPairingNotifications = new Set<string>()

  constructor(
    private readonly store: Pick<
      DeviceRegistryStore,
      'devices' | 'getDevice' | 'replaceRow' | 'showUnsaved'
    >,
    private readonly sessionTokens: Pick<DeviceSessionTokens, 'drop'>,
    private readonly unsaved: Pick<UnsavedDeviceChanges, 'add' | 'addRetried'>,
    private readonly flush: Pick<
      DeviceSightingFlush,
      'scheduleRetry' | 'scheduleSoon' | 'scheduleTimestampOnly'
    >,
    private readonly notices: Pick<PairedDeviceNotices, 'publish'>
  ) {}

  /** A phone's claimed model and app build, sent on each connect; display only, the name is left alone. */
  setMobileIdentity(deviceId: string, identity: MobileDeviceIdentity): boolean {
    const current = this.store.getDevice(deviceId)
    if (current?.scope !== 'mobile') {
      return false
    }
    if (sameMobileDeviceIdentity(current.mobileIdentity, identity)) {
      return true
    }
    // Held in memory and written by the coalesced flush, like a label refresh: a phone that keeps
    // changing its claim cannot force a synchronous registry save per call.
    this.store.showUnsaved(
      this.store.devices.map((device) =>
        device.deviceId === deviceId ? { ...device, mobileIdentity: identity } : device
      )
    )
    this.unsaved.addRetried()
    this.flush.scheduleSoon()
    this.notices.publish(this.store.devices)
    return true
  }

  get seenDeviceIds(): ReadonlySet<string> {
    return this.seen
  }

  updateLastSeen(
    deviceId: string,
    sourceClass?: NetworkSourceClass,
    framing?: DeviceSightingFraming
  ): void {
    // Persist first sighting inline or rotation could delete a paired row still pending on disk.
    this.seen.add(deviceId)
    const current = this.store.devices.find((d) => d.deviceId === deviceId)
    if (current && current.parentDeviceId === undefined) {
      this.sessionTokens.drop([deviceId])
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
      this.store.replaceRow(deviceId, sight)
    } catch (error) {
      // Keep the sighting in memory so any later save writes it, and retry until one lands.
      this.store.showUnsaved(
        this.store.devices.map((d) => (d.deviceId === deviceId ? sight(d) : d))
      )
      this.unsaved.addRetried()
      this.flush.scheduleRetry()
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
    const existing = this.store.devices.find((d) => d.deviceId === deviceId)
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
    const updated = withDeviceSighting(seen(existing, seenAt, sourceClass), seenAt, framing)
    const metadataChanged =
      updated.lastSourceClass !== existing.lastSourceClass ||
      usesLegacyE2EE(updated) !== usesLegacyE2EE(existing)
    this.store.showUnsaved(
      this.store.devices.map((device) => (device === existing ? updated : device))
    )
    this.unsaved.add()
    if (metadataChanged) {
      this.flush.scheduleSoon()
    } else {
      this.flush.scheduleTimestampOnly(deviceId, seenAt)
    }
    return this.pendingFirstPairingNotifications.delete(deviceId) ? existing : null
  }

  /** Upgrade a generic/date-based mobile label in memory and coalesce disk persistence with deferred sightings. */
  refreshMobileDeviceLabel(deviceId: string, label: unknown): boolean {
    const current = this.store.getDevice(deviceId)
    const nextName = current ? upgradedMobileDeviceLabel(current, label) : null
    if (!nextName) {
      return false
    }
    this.store.showUnsaved(
      this.store.devices.map((device) =>
        device.deviceId === deviceId ? { ...device, name: nextName } : device
      )
    )
    this.unsaved.addRetried()
    this.flush.scheduleSoon()
    this.notices.publish(this.store.devices)
    return true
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
