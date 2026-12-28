import type { DeviceEntry } from './device-entry'

export type DeviceFlushBatch = {
  readonly writeGeneration: number
  readonly dirtyGeneration: number
  readonly retryEpoch: number
}

/** Which in-memory changes the registry file still lacks, and the timer that will write them. */
export class UnsavedDeviceChanges {
  private dirtyGeneration = 0
  private persistedGeneration = 0
  /** Incremented on foreground saves and external edits to invalidate an older async flush stage. */
  private writeGeneration = 0
  /** First sightings and label refreshes must retry if a deferred flush fails transiently. */
  private retryPending = false
  private retryEpoch = 0
  private timer: NodeJS.Timeout | null = null
  private timerDueAt = Number.POSITIVE_INFINITY
  /** Wall-clock time each live device was last successfully published to disk. */
  private readonly sightingPublishedAt = new Map<string, number>()

  get newest(): number {
    return this.dirtyGeneration
  }

  get mustRetry(): boolean {
    return this.retryPending
  }

  get flushScheduled(): boolean {
    return this.timer !== null
  }

  add(): void {
    this.dirtyGeneration++
  }

  addRetried(): void {
    this.dirtyGeneration++
    this.retryEpoch++
    this.retryPending = true
  }

  /** Whether the file still lacks the change of this generation; by default the newest. */
  lacks(generation = this.dirtyGeneration): boolean {
    return generation > this.persistedGeneration
  }

  lastPublishedAt(deviceId: string): number {
    return this.sightingPublishedAt.get(deviceId) ?? 0
  }

  /** Runs `flush` after `delayMs`, unless one is already due sooner. */
  scheduleFlush(delayMs: number, flush: () => void): void {
    const dueAt = Date.now() + delayMs
    if (this.timer) {
      if (dueAt >= this.timerDueAt) {
        return
      }
      this.cancelFlush()
    }
    this.timerDueAt = dueAt
    this.timer = setTimeout(() => {
      this.timer = null
      this.timerDueAt = Number.POSITIVE_INFINITY
      flush()
    }, delayMs)
    this.timer.unref?.()
  }

  cancelFlush(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    this.timerDueAt = Number.POSITIVE_INFINITY
  }

  beginBatch(): DeviceFlushBatch {
    return {
      writeGeneration: this.writeGeneration,
      dirtyGeneration: this.dirtyGeneration,
      retryEpoch: this.retryEpoch
    }
  }

  isCurrent(batch: DeviceFlushBatch): boolean {
    return this.writeGeneration === batch.writeGeneration
  }

  invalidateBatches(): void {
    this.writeGeneration++
  }

  /** A foreground save wrote every change up to `generation`, making a pending flush redundant. */
  saved(generation: number, written: readonly DeviceEntry[]): void {
    this.writeGeneration++
    this.persistedGeneration = generation
    this.recordPublishedAt(written, Date.now())
    this.cancelFlush()
    this.retryPending = false
  }

  flushed(batch: DeviceFlushBatch, persisted: readonly DeviceEntry[]): void {
    this.recordPublishedAt(persisted, Date.now())
    if (batch.dirtyGeneration > this.persistedGeneration) {
      this.persistedGeneration = batch.dirtyGeneration
    }
    if (batch.retryEpoch === this.retryEpoch) {
      this.retryPending = false
    }
  }

  seedLoadedSightingTimes(devices: readonly DeviceEntry[]): void {
    for (const device of devices) {
      if (device.lastSeenAt > 0 && !this.sightingPublishedAt.has(device.deviceId)) {
        this.sightingPublishedAt.set(device.deviceId, device.lastSeenAt)
      }
    }
  }

  private recordPublishedAt(devices: readonly DeviceEntry[], publishedAt: number): void {
    const liveIds = new Set<string>()
    for (const device of devices) {
      liveIds.add(device.deviceId)
      if (device.lastSeenAt > 0) {
        this.sightingPublishedAt.set(device.deviceId, publishedAt)
      }
    }
    for (const deviceId of this.sightingPublishedAt.keys()) {
      if (!liveIds.has(deviceId)) {
        this.sightingPublishedAt.delete(deviceId)
      }
    }
  }
}
