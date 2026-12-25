import type { DeviceRegistryStore } from './device-registry-store'
import type { UnsavedDeviceChanges } from './unsaved-device-changes'

// Coalesce reconnect bookkeeping: each Windows save otherwise spawns synchronous ACL PowerShell twice.
const LAST_SEEN_FLUSH_DELAY_MS = 250
// Throttle repeat lastSeenAt-only disk rewrites to bound fsync/disk churn on reconnect storms.
const REPEAT_LAST_SEEN_THROTTLE_MS = 60_000
// Unpersisted, a restart would refuse and prune a signed-in row as an expired unused offer.
const FIRST_SIGHTING_RETRY_MS = 60_000

/** Writes sightings and labels to disk after a delay, one async write at a time. */
export class DeviceSightingFlush {
  private inFlight: Promise<void> | null = null
  /** Dirty generation of the newest urgent change queued during a flush; stale once persisted. */
  private queuedUrgentGeneration = 0
  private readonly queuedTimestampOnlyDeviceIds = new Set<string>()

  constructor(
    private readonly store: Pick<DeviceRegistryStore, 'devices' | 'save' | 'saveDeferred'>,
    private readonly unsaved: UnsavedDeviceChanges
  ) {}

  /** For a change that is more than a newer timestamp. */
  scheduleSoon(): void {
    this.schedule(LAST_SEEN_FLUSH_DELAY_MS, true)
  }

  scheduleRetry(): void {
    this.schedule(FIRST_SIGHTING_RETRY_MS, true)
  }

  scheduleTimestampOnly(deviceId: string, now: number): void {
    if (this.inFlight) {
      this.queuedTimestampOnlyDeviceIds.add(deviceId)
      return
    }
    this.schedule(this.timestampOnlyDelayMs(deviceId, now), false)
  }

  private recomputeQueuedTimestampOnlyDelayMs(now: number): number {
    let delay = Number.POSITIVE_INFINITY
    for (const deviceId of this.queuedTimestampOnlyDeviceIds) {
      delay = Math.min(delay, this.timestampOnlyDelayMs(deviceId, now))
    }
    return Number.isFinite(delay) ? delay : LAST_SEEN_FLUSH_DELAY_MS
  }

  private timestampOnlyDelayMs(deviceId: string, now: number): number {
    const lastPublishedAt = this.unsaved.lastPublishedAt(deviceId)
    const elapsedMs = now - lastPublishedAt
    return elapsedMs >= REPEAT_LAST_SEEN_THROTTLE_MS
      ? LAST_SEEN_FLUSH_DELAY_MS
      : Math.max(LAST_SEEN_FLUSH_DELAY_MS, REPEAT_LAST_SEEN_THROTTLE_MS - Math.max(0, elapsedMs))
  }

  private schedule(delayMs: number, urgent: boolean): void {
    if (this.inFlight) {
      if (urgent) {
        this.queuedUrgentGeneration = this.unsaved.newest
      }
      return
    }
    this.unsaved.scheduleFlush(delayMs, () => this.start())
  }

  private start(): void {
    if (this.inFlight) {
      return
    }
    if (!this.unsaved.lacks() && !this.unsaved.mustRetry) {
      return
    }
    const snapshotDevices = [...this.store.devices]
    const batch = this.unsaved.beginBatch()
    const settleFlush = (outcome: 'published' | 'stale' | 'failed'): void => {
      if (this.inFlight === pending) {
        this.inFlight = null
      }
      const urgent = this.unsaved.lacks(this.queuedUrgentGeneration)
      this.queuedUrgentGeneration = 0
      const dirty = this.unsaved.lacks()
      const hasNewWork = this.unsaved.newest > batch.dirtyGeneration
      if (dirty && (hasNewWork || outcome === 'stale')) {
        // A foreground save that already wrote this batch leaves only throttled timestamp work.
        const staleUnwritten = outcome === 'stale' && this.unsaved.lacks(batch.dirtyGeneration)
        const delay =
          urgent || staleUnwritten
            ? LAST_SEEN_FLUSH_DELAY_MS
            : this.recomputeQueuedTimestampOnlyDelayMs(Date.now())
        this.queuedTimestampOnlyDeviceIds.clear()
        this.schedule(delay, urgent)
        return
      }
      this.queuedTimestampOnlyDeviceIds.clear()
      if (this.unsaved.mustRetry && (outcome === 'stale' || outcome === 'failed')) {
        this.schedule(
          outcome === 'stale' ? LAST_SEEN_FLUSH_DELAY_MS : FIRST_SIGHTING_RETRY_MS,
          true
        )
      }
    }
    const pending = this.store.saveDeferred(snapshotDevices, batch).then(
      (result) => settleFlush(result),
      (error) => {
        console.error('[runtime] Failed to persist device lastSeen:', error)
        settleFlush('failed')
      }
    )
    this.inFlight = pending
  }

  flushNow(): void {
    const hasPendingWork =
      this.unsaved.flushScheduled || this.inFlight !== null || this.unsaved.lacks()
    if (!hasPendingWork) {
      return
    }
    this.unsaved.cancelFlush()
    this.queuedUrgentGeneration = 0
    this.queuedTimestampOnlyDeviceIds.clear()
    if (!this.unsaved.lacks() && !this.unsaved.mustRetry) {
      this.unsaved.invalidateBatches()
      return
    }
    // Failed bookkeeping must not terminate the runtime.
    try {
      this.store.save(this.store.devices)
    } catch (error) {
      console.error('[runtime] Failed to persist device lastSeen:', error)
      if (this.unsaved.mustRetry) {
        this.schedule(FIRST_SIGHTING_RETRY_MS, true)
      }
    }
  }
}
