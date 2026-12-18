import { usesLegacyE2EE, withDeviceSighting, type DeviceSightingFraming } from './device-sighting'
import { DeviceRegistryStore } from './device-registry-store'
import type { DeviceEntry } from './device-entry'
import type { DeviceScope } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { expiredPairingOffers, pendingPairingOffers } from './pairing-offer-expiry'
import type { NetworkSourceClass } from '../../transports/websocket/source-admission/network-source-class'
import { sanitizeDeviceLabel } from '../../../../../shared/remote-runtime/pairing/device-key-proof'
import { mobileDeviceLabelSpecificity } from '../../../../../shared/remote-runtime/pairing/mobile-device-label'

// Coalesce reconnect bookkeeping: each Windows save otherwise spawns synchronous ACL PowerShell twice.
const LAST_SEEN_FLUSH_DELAY_MS = 250
// Throttle repeat lastSeenAt-only disk rewrites to bound fsync/disk churn on reconnect storms.
const REPEAT_LAST_SEEN_THROTTLE_MS = 60_000
// Unpersisted, a restart would refuse and prune a signed-in row as an expired unused offer.
const FIRST_SIGHTING_RETRY_MS = 60_000

/** Device sightings: last-seen bookkeeping, persisted inline on a first sighting and coalesced after. */
export class DeviceRegistrySightings extends DeviceRegistryStore {
  /** First sightings this session, kept even when their persist failed. */
  protected readonly seenDeviceIds = new Set<string>()
  private readonly pendingFirstPairingNotifications = new Set<string>()
  /** Dirty generation of the newest urgent change queued during a flush; stale once persisted. */
  private queuedUrgentGeneration = 0
  private readonly queuedTimestampOnlyDeviceIds = new Set<string>()

  /** A paired client's offers only when `createdByDeviceId` is given; the owner's call sees every one. */
  listPendingDevices(scope: DeviceScope, createdByDeviceId?: string): DeviceEntry[] {
    const offers = pendingPairingOffers(this.devices, scope, this.seenDeviceIds)
    return createdByDeviceId === undefined
      ? offers
      : offers.filter((offer) => offer.createdByDeviceId === createdByDeviceId)
  }

  // Expire before enqueueing a family revoke. A failed enqueue leaves a non-reusable row for retry.
  retirePendingMobileOffers(filter: {
    createdByDeviceId?: string
    deviceId?: string
  }): DeviceEntry[] {
    this.adoptExternalEdits({ fresh: true })
    const pending = this.listPendingDevices('mobile', filter.createdByDeviceId)
    const ids = new Set(
      pending
        .filter((d) => filter.deviceId === undefined || d.deviceId === filter.deviceId)
        .map((d) => d.deviceId)
    )
    const now = Date.now()
    let changed = false
    const next = this.devices.map((d) => {
      if (!ids.has(d.deviceId) || !d.relayBinding || (d.offerExpiresAt ?? Infinity) <= now) {
        return d
      }
      changed = true
      return { ...d, offerExpiresAt: now }
    })
    if (changed) {
      this.devices = this.save(next, { durable: true })
    }
    return this.listPendingDevices('mobile').filter((d) => ids.has(d.deviceId))
  }

  removePendingMobileDevice(deviceId: string): boolean {
    if (!this.listPendingDevices('mobile').some((d) => d.deviceId === deviceId)) {
      return false
    }
    const next = this.devices.filter((d) => d.deviceId !== deviceId)
    return !this.save(next, { preservePaired: true }).some((d) => d.deviceId === deviceId)
  }

  listExpiredPairingOffers(scope: DeviceScope): DeviceEntry[] {
    return expiredPairingOffers(this.devices, this.seenDeviceIds).filter((d) => d.scope === scope)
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
      this.dirtyGeneration++
      this.retryEpoch++
      this.deferredRetryPending = true
      this.scheduleLastSeenFlush(FIRST_SIGHTING_RETRY_MS, true)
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
    const updated = withDeviceSighting(seen(existing, seenAt, sourceClass), seenAt, framing)
    const metadataChanged =
      updated.lastSourceClass !== existing.lastSourceClass ||
      usesLegacyE2EE(updated) !== usesLegacyE2EE(existing)
    this.devices = this.devices.map((device) => (device === existing ? updated : device))
    this.dirtyGeneration++
    if (metadataChanged) {
      this.scheduleLastSeenFlush(LAST_SEEN_FLUSH_DELAY_MS, true)
    } else {
      this.scheduleTimestampOnlyFlush(deviceId, seenAt)
    }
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
    this.dirtyGeneration++
    this.retryEpoch++
    this.deferredRetryPending = true
    this.scheduleLastSeenFlush(LAST_SEEN_FLUSH_DELAY_MS, true)
    this.publishPairedDevicesChange(this.devices)
    return true
  }

  private timestampOnlyDelayMs(deviceId: string, now: number): number {
    const lastPublishedAt = this.lastPublishedSightingAt.get(deviceId) ?? 0
    const elapsedMs = now - lastPublishedAt
    return elapsedMs >= REPEAT_LAST_SEEN_THROTTLE_MS
      ? LAST_SEEN_FLUSH_DELAY_MS
      : Math.max(LAST_SEEN_FLUSH_DELAY_MS, REPEAT_LAST_SEEN_THROTTLE_MS - Math.max(0, elapsedMs))
  }

  private scheduleTimestampOnlyFlush(deviceId: string, now: number): void {
    if (this.inFlightLastSeenFlush) {
      this.queuedTimestampOnlyDeviceIds.add(deviceId)
      return
    }
    this.scheduleLastSeenFlush(this.timestampOnlyDelayMs(deviceId, now), false)
  }

  private recomputeQueuedTimestampOnlyDelayMs(now: number): number {
    let delay = Number.POSITIVE_INFINITY
    for (const deviceId of this.queuedTimestampOnlyDeviceIds) {
      delay = Math.min(delay, this.timestampOnlyDelayMs(deviceId, now))
    }
    return Number.isFinite(delay) ? delay : LAST_SEEN_FLUSH_DELAY_MS
  }

  private scheduleLastSeenFlush(delayMs: number, urgent: boolean): void {
    if (this.inFlightLastSeenFlush) {
      if (urgent) {
        this.queuedUrgentGeneration = this.dirtyGeneration
      }
      return
    }
    const dueAt = Date.now() + delayMs
    if (this.pendingLastSeenFlush) {
      if (dueAt >= this.pendingLastSeenFlushDueAt) {
        return
      }
      this.cancelPendingLastSeenFlush()
    }
    this.pendingLastSeenFlushDueAt = dueAt
    this.pendingLastSeenFlush = setTimeout(() => {
      this.pendingLastSeenFlush = null
      this.pendingLastSeenFlushDueAt = Number.POSITIVE_INFINITY
      this.startAsyncLastSeenFlush()
    }, delayMs)
    this.pendingLastSeenFlush.unref?.()
  }

  private startAsyncLastSeenFlush(): void {
    if (this.inFlightLastSeenFlush) {
      return
    }
    if (this.dirtyGeneration <= this.persistedGeneration && !this.deferredRetryPending) {
      return
    }
    const snapshotDevices = [...this.devices]
    const batchWriteGeneration = this.writeGeneration
    const batchDirtyGeneration = this.dirtyGeneration
    const batchRetryEpoch = this.retryEpoch
    const settleFlush = (outcome: 'published' | 'stale' | 'failed'): void => {
      if (this.inFlightLastSeenFlush === pending) {
        this.inFlightLastSeenFlush = null
      }
      const urgent = this.queuedUrgentGeneration > this.persistedGeneration
      this.queuedUrgentGeneration = 0
      const dirty = this.dirtyGeneration > this.persistedGeneration
      const hasNewWork = this.dirtyGeneration > batchDirtyGeneration
      if (dirty && (hasNewWork || outcome === 'stale')) {
        // A foreground save that already wrote this batch leaves only throttled timestamp work.
        const staleUnwritten =
          outcome === 'stale' && batchDirtyGeneration > this.persistedGeneration
        const delay =
          urgent || staleUnwritten
            ? LAST_SEEN_FLUSH_DELAY_MS
            : this.recomputeQueuedTimestampOnlyDelayMs(Date.now())
        this.queuedTimestampOnlyDeviceIds.clear()
        this.scheduleLastSeenFlush(delay, urgent)
        return
      }
      this.queuedTimestampOnlyDeviceIds.clear()
      if (this.deferredRetryPending && (outcome === 'stale' || outcome === 'failed')) {
        this.scheduleLastSeenFlush(
          outcome === 'stale' ? LAST_SEEN_FLUSH_DELAY_MS : FIRST_SIGHTING_RETRY_MS,
          true
        )
      }
    }
    const pending = this.saveDeferredAsync(
      snapshotDevices,
      batchWriteGeneration,
      batchDirtyGeneration,
      batchRetryEpoch
    ).then(
      (result) => settleFlush(result),
      (error) => {
        console.error('[runtime] Failed to persist device lastSeen:', error)
        settleFlush('failed')
      }
    )
    this.inFlightLastSeenFlush = pending
  }

  flushPendingLastSeen(): void {
    const hasPendingWork =
      this.pendingLastSeenFlush !== null ||
      this.inFlightLastSeenFlush !== null ||
      this.dirtyGeneration > this.persistedGeneration
    if (!hasPendingWork) {
      return
    }
    this.cancelPendingLastSeenFlush()
    this.queuedUrgentGeneration = 0
    this.queuedTimestampOnlyDeviceIds.clear()
    if (this.dirtyGeneration <= this.persistedGeneration && !this.deferredRetryPending) {
      this.writeGeneration++
      return
    }
    // Failed bookkeeping must not terminate the runtime.
    try {
      this.devices = this.save(this.devices)
    } catch (error) {
      console.error('[runtime] Failed to persist device lastSeen:', error)
      if (this.deferredRetryPending) {
        this.scheduleLastSeenFlush(FIRST_SIGHTING_RETRY_MS, true)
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
