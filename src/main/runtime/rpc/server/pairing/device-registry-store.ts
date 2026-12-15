import { join } from 'node:path'
import { removeStaleDurableWriteTempFiles } from '../../../../filesystem/durable-file-write'
import { DEVICE_REGISTRY_FILENAME } from './mobile-pairing-files'
import { withoutEphemeralRows } from './ephemeral-device-rows'
import { DeviceRegistryWriter, mergeDeviceRegistrySave } from './device-registry-disk-merge'
import { isPairedMobileDevice, type DeviceEntry, type TokenDeviceEntry } from './device-entry'
import { hasPlaintextTokens, matchesDeviceToken } from './device-token-hash'
import { usesLegacyE2EE } from './device-sighting'

export type PairedDevicesChange = {
  /** True when only paired mobile display names changed; skips browser-row and relay-roster rebuilds. */
  labelOnly: boolean
}

const STALE_WRITE_TEMP_AGE_MS = 24 * 60 * 60 * 1000

/** Registry persistence: every change is written merged over the file before memory takes it. */
export class DeviceRegistryStore {
  private readonly registryPath: string
  protected devices: DeviceEntry[] = []
  /** Plaintext tokens kept only in memory for pending offers and delegated syncs minted this session. */
  protected readonly sessionTokens = new Map<string, string>()
  /** Never overwrite an unreadable registry from the empty in-memory list. */
  protected registryUnreadable = false
  /** Parse failures prevent authoritative absence/revocation verdicts. */
  protected registryDoubtful = false
  /** This launch's read lost rows, so its list misses devices that still exist. */
  private registryLostRows = false
  private corruptFilePending = false
  protected pendingLastSeenFlush: NodeJS.Timeout | null = null
  protected pendingLastSeenFlushDueAt = Number.POSITIVE_INFINITY
  protected inFlightLastSeenFlush: Promise<void> | null = null
  /** First sightings and label refreshes must retry if a deferred flush fails transiently. */
  protected deferredRetryPending = false
  /** Incremented on foreground saves and external edits to invalidate an older async flush stage. */
  protected writeGeneration = 0
  protected dirtyGeneration = 0
  protected persistedGeneration = 0
  protected retryEpoch = 0
  /** Wall-clock time each live device was last successfully published to disk. */
  protected readonly lastPublishedSightingAt = new Map<string, number>()
  private readonly writer: DeviceRegistryWriter
  private onPairedDevicesChanged: ((change: PairedDevicesChange) => void) | null = null
  private pairedDevicesStructuralKey = ''
  private pairedDevicesLabelsKey = ''

  constructor(userDataPath: string) {
    this.registryPath = join(userDataPath, DEVICE_REGISTRY_FILENAME)
    this.writer = new DeviceRegistryWriter(this.registryPath)
    // #20497: reap temp files orphaned by a crash before rename.
    void removeStaleDurableWriteTempFiles(this.registryPath, {
      minimumAgeMs: STALE_WRITE_TEMP_AGE_MS
    })
    this.load()
  }

  /** False when this launch's read failed or lost rows: the list is not the paired devices.
   *  An old quarantined copy alone doesn't count; it stays until someone removes it. */
  isReadable(): boolean {
    return !this.registryUnreadable && !this.registryLostRows
  }

  getDevice(deviceId: string): DeviceEntry | null {
    return this.devices.find((d) => d.deviceId === deviceId) ?? null
  }

  /** Plaintext token for an unscanned offer or delegated child created in this process. */
  getSessionToken(deviceId: string): string | undefined {
    const device = this.getDevice(deviceId)
    return device ? (this.sessionTokens.get(deviceId) ?? device.token) : undefined
  }

  matchesDeviceToken(deviceId: string, token: string): boolean {
    const device = this.getDevice(deviceId)
    return device !== null && matchesDeviceToken(device, token)
  }

  protected pendingOffersWithSessionTokens(offers: readonly DeviceEntry[]): TokenDeviceEntry[] {
    const result: TokenDeviceEntry[] = []
    for (const offer of offers) {
      const token = this.sessionTokens.get(offer.deviceId) ?? offer.token
      if (token !== undefined) {
        result.push({ ...offer, token })
      }
    }
    return result
  }

  protected dropSessionTokens(deviceIds: Iterable<string>): void {
    for (const deviceId of deviceIds) {
      this.sessionTokens.delete(deviceId)
    }
  }

  private pruneSessionTokens(devices: readonly DeviceEntry[]): void {
    if (this.sessionTokens.size === 0) {
      return
    }
    const liveIds = new Set(devices.map((device) => device.deviceId))
    for (const deviceId of this.sessionTokens.keys()) {
      if (!liveIds.has(deviceId)) {
        this.sessionTokens.delete(deviceId)
      }
    }
  }

  /** Fires when a save, label refresh, or adopted external edit changes a listed phone or runtime grant. */
  setOnPairedDevicesChanged(listener: ((change: PairedDevicesChange) => void) | null): void {
    this.onPairedDevicesChanged = listener
  }

  protected saveOrLog(
    options: { durable?: boolean },
    action: string,
    before = this.devices,
    next = this.devices
  ): void {
    try {
      this.devices = this.save(next, options, before)
    } catch (error) {
      console.error(`[runtime] Failed to ${action}:`, error)
    }
  }

  protected cancelPendingLastSeenFlush(): void {
    if (this.pendingLastSeenFlush) {
      clearTimeout(this.pendingLastSeenFlush)
      this.pendingLastSeenFlush = null
    }
    this.pendingLastSeenFlushDueAt = Number.POSITIVE_INFINITY
  }

  /** Auth checks see a disk removal (an admin revoke) within a second; `fresh` planners see it now. */
  protected adoptExternalEdits(options: { fresh?: boolean } = {}): void {
    // An unreadable load refuses everything until restart; there is nothing to merge into.
    if (!this.registryUnreadable) {
      const adopted = this.writer.adoptExternalEdits(this.devices, options)
      if (adopted) {
        this.devices = adopted
        this.writeGeneration++
        this.pruneSessionTokens(adopted)
        this.publishPairedDevicesChange(adopted)
      }
    }
  }

  private load(): void {
    const read = this.writer.read()
    this.registryUnreadable = read.unreadable
    this.registryDoubtful = read.doubtful
    this.registryLostRows = read.lostRows
    this.corruptFilePending = read.corruptFilePending
    this.devices = withoutEphemeralRows(read.devices)
    for (const device of this.devices) {
      if (
        device.token !== undefined &&
        (device.lastSeenAt === 0 || device.parentDeviceId !== undefined)
      ) {
        this.sessionTokens.set(device.deviceId, device.token)
      }
    }
    // Drop dead session-only keys and migrate legacy plaintext bearer tokens to hashes on boot.
    if (this.devices.length !== read.devices.length || hasPlaintextTokens(this.devices)) {
      this.saveOrLog({ durable: true }, 'migrate device registry on startup', read.devices)
    }
    this.seedLoadedSightingTimes(this.devices)
    this.pairedDevicesStructuralKey = pairedDevicesStructuralKeyOf(this.devices)
    this.pairedDevicesLabelsKey = pairedDevicesLabelsKeyOf(this.devices)
  }

  // Persist before memory swap so failed writes cannot diverge authorization state.
  protected replaceRow(deviceId: string, update: (device: DeviceEntry) => DeviceEntry): boolean {
    const index = this.devices.findIndex((candidate) => candidate.deviceId === deviceId)
    if (index === -1) {
      return false
    }
    const nextDevices = this.devices.map((device, candidateIndex) =>
      candidateIndex === index ? update(device) : device
    )
    this.devices = this.save(nextDevices)
    // False when the file had already lost the row: the update did not apply.
    return this.devices.some((candidate) => candidate.deviceId === deviceId)
  }

  private assertReadable(): void {
    if (this.registryUnreadable) {
      throw new Error(
        `Cannot read the device registry at ${this.registryPath}: the read failed. Refusing to overwrite it, which would revoke every paired device.`
      )
    }
  }

  /** A bootstrap pairing's row, minted before this host existed with its own id and token. False
   *  when that id already has a row, so a restart never re-adds one a client used or an admin removed. */
  adoptBootstrapDevice(entry: TokenDeviceEntry): boolean {
    this.adoptExternalEdits({ fresh: true })
    if (this.devices.some((device) => device.deviceId === entry.deviceId)) {
      return false
    }
    this.devices = this.save([...this.devices, entry])
    this.sessionTokens.set(entry.deviceId, entry.token)
    return true
  }

  /** Writes `devices` merged over the file as it is now; memory takes the result. */
  protected save(
    devices: readonly DeviceEntry[],
    options: { durable?: boolean } = {},
    before: readonly DeviceEntry[] = this.devices
  ): DeviceEntry[] {
    this.assertReadable()
    const savedDirtyGeneration = this.dirtyGeneration
    let reconciled = false
    const reconcile = (written: DeviceEntry[]): void => {
      if (reconciled) {
        return
      }
      reconciled = true
      this.writeGeneration++
      this.persistedGeneration = savedDirtyGeneration
      this.pruneSessionTokens(written)
      this.recordPublishedAt(written, Date.now())
      // Every save includes current timestamps and labels, making a pending deferred flush redundant.
      this.cancelPendingLastSeenFlush()
      this.deferredRetryPending = false
      // Memory takes the write before listeners run, so a listener reads the devices it was told of.
      this.devices = written
      this.publishPairedDevicesChange(written)
    }
    const written = this.writer.write(before, devices, {
      ...options,
      backupCorrupt: this.corruptFilePending,
      onCorruptBackedUp: () => {
        this.corruptFilePending = false
      },
      // Strict writes may throw on post-rename dir sync; reconcile once before surfacing the error.
      onPublished: reconcile
    })
    reconcile(written)
    return written
  }

  protected async saveDeferredAsync(
    snapshotDevices: readonly DeviceEntry[],
    batchWriteGeneration: number,
    batchDirtyGeneration: number,
    batchRetryEpoch: number
  ): Promise<'published' | 'stale'> {
    this.assertReadable()
    return this.writer.writeAsync(snapshotDevices, snapshotDevices, {
      backupCorrupt: this.corruptFilePending,
      onCorruptBackedUp: () => {
        this.corruptFilePending = false
      },
      isValid: () => this.writeGeneration === batchWriteGeneration,
      onPublished: (persisted) => {
        if (this.writeGeneration !== batchWriteGeneration) {
          return
        }
        const merged = mergeDeviceRegistrySave(
          snapshotDevices,
          this.devices,
          {
            devices: persisted,
            unreadable: false,
            doubtful: false,
            lostRows: false,
            corruptFilePending: false
          },
          this.writer.getRemovedIds()
        )
        this.devices = merged
        this.pruneSessionTokens(merged)
        this.recordPublishedAt(persisted, Date.now())
        if (batchDirtyGeneration > this.persistedGeneration) {
          this.persistedGeneration = batchDirtyGeneration
        }
        if (batchRetryEpoch === this.retryEpoch) {
          this.deferredRetryPending = false
        }
        this.publishPairedDevicesChange(merged)
      }
    })
  }

  private seedLoadedSightingTimes(devices: readonly DeviceEntry[]): void {
    for (const device of devices) {
      if (device.lastSeenAt > 0 && !this.lastPublishedSightingAt.has(device.deviceId)) {
        this.lastPublishedSightingAt.set(device.deviceId, device.lastSeenAt)
      }
    }
  }

  private recordPublishedAt(devices: readonly DeviceEntry[], publishedAt: number): void {
    const liveIds = new Set<string>()
    for (const device of devices) {
      liveIds.add(device.deviceId)
      if (device.lastSeenAt > 0) {
        this.lastPublishedSightingAt.set(device.deviceId, publishedAt)
      }
    }
    for (const deviceId of this.lastPublishedSightingAt.keys()) {
      if (!liveIds.has(deviceId)) {
        this.lastPublishedSightingAt.delete(deviceId)
      }
    }
  }

  protected publishPairedDevicesChange(devices: readonly DeviceEntry[]): void {
    const structuralKey = pairedDevicesStructuralKeyOf(devices)
    const labelsKey = pairedDevicesLabelsKeyOf(devices)
    const structuralChanged = structuralKey !== this.pairedDevicesStructuralKey
    const labelsChanged = labelsKey !== this.pairedDevicesLabelsKey
    if (!structuralChanged && !labelsChanged) {
      return
    }
    this.pairedDevicesStructuralKey = structuralKey
    this.pairedDevicesLabelsKey = labelsKey
    try {
      this.onPairedDevicesChanged?.({ labelOnly: !structuralChanged })
    } catch (error) {
      // The change already landed; a failing listener must not stop callers from taking it.
      console.error('[runtime] Paired device change listener failed:', error)
    }
  }
}

// Leaves out lastSeenAt and mobile labels: structural changes govern browser rows and relay rosters.
function pairedDevicesStructuralKeyOf(devices: readonly DeviceEntry[]): string {
  return JSON.stringify(
    devices
      .filter((device) => device.scope === 'runtime' || isPairedMobileDevice(device))
      .map((device) =>
        device.scope === 'runtime'
          ? device.deviceId
          : [device.deviceId, usesLegacyE2EE(device), device.bearerRetired === true]
      )
  )
}

function pairedDevicesLabelsKeyOf(devices: readonly DeviceEntry[]): string {
  return JSON.stringify(
    devices
      .filter((device) => isPairedMobileDevice(device))
      .map((device) => [device.deviceId, device.name])
  )
}
