import { join } from 'node:path'
import { removeStaleDurableWriteTempFiles } from '../../../../filesystem/durable-file-write'
import { DEVICE_REGISTRY_FILENAME } from './mobile-pairing-files'
import { withoutEphemeralRows } from './ephemeral-device-rows'
import {
  DeviceRegistryDiskRefusalError,
  DeviceRegistryWriter,
  mergeDeviceRegistrySave,
  type DeviceRegistryPublishMeta
} from './device-registry-disk-merge'
import { sameGrants, type DeviceEntry } from './device-entry'
import { sameRawBytes, type DeviceRegistryFileRead } from './device-registry-file-read'
import type { DeviceSessionTokens } from './device-session-tokens'
import { hasPlaintextTokens } from './device-token-hash'
import type { PairedDeviceNotices } from './paired-device-notices'
import type { DeviceFlushBatch, UnsavedDeviceChanges } from './unsaved-device-changes'

export type { PairedDevicesChange } from './paired-device-notices'

const STALE_WRITE_TEMP_AGE_MS = 24 * 60 * 60 * 1000

/** The device rows, in memory and on disk: every change is written merged over the file before memory takes it. */
export class DeviceRegistryStore {
  private readonly registryPath: string
  private rows: DeviceEntry[] = []
  /** Never overwrite an unreadable registry from the empty in-memory list. */
  private registryUnreadable = false
  /** Parse failures or quarantine copies prevent authoritative absence/revocation verdicts. */
  private registryDoubtful = false
  /** This launch's read lost rows, so its list misses devices that still exist. */
  private registryLostRows = false
  /** Most recent runtime disk read saw unreadable or corrupt registry contents. */
  private hotReadCorrupt = false
  /** Exact raw file bytes observed on a corrupt startup read; cleared on any differing observation or save. */
  private startupCorruptRawBytes: Buffer | null = null
  /** True once the one-time quarantine backup has been created for `startupCorruptRawBytes`. */
  private startupCorruptQuarantined = false
  /** Monotonic version incremented on every disk observation (sync read, async read, writer prep/recheck/CAS, save). */
  private observationVersion = 0
  private readonly writer: DeviceRegistryWriter

  constructor(
    userDataPath: string,
    private readonly sessionTokens: Pick<DeviceSessionTokens, 'dropAllExcept' | 'keep'>,
    private readonly unsaved: Pick<
      UnsavedDeviceChanges,
      'flushed' | 'invalidateBatches' | 'isCurrent' | 'newest' | 'saved' | 'seedLoadedSightingTimes'
    >,
    private readonly notices: Pick<PairedDeviceNotices, 'publish' | 'startFrom'>
  ) {
    this.registryPath = join(userDataPath, DEVICE_REGISTRY_FILENAME)
    this.writer = new DeviceRegistryWriter(this.registryPath)
    // #20497: reap temp files orphaned by a crash before rename.
    void removeStaleDurableWriteTempFiles(this.registryPath, {
      minimumAgeMs: STALE_WRITE_TEMP_AGE_MS
    })
    this.load()
  }

  get devices(): DeviceEntry[] {
    return this.rows
  }

  getPath(): string {
    return this.registryPath
  }

  getObservationVersion(): number {
    return this.observationVersion
  }

  /** False when this launch's read failed or lost rows: the list is not the paired devices.
   *  An old quarantined copy alone doesn't count; it stays until someone removes it. */
  isReadable(): boolean {
    return !this.registryUnreadable && !this.registryLostRows
  }

  /** False when startup or the latest runtime disk read could not trust the file contents. */
  isWebhookDiskReadable(): boolean {
    return this.isReadable() && !this.hotReadCorrupt
  }

  /** False when a device missing from the list may still be paired. */
  provesAbsence(): boolean {
    return !this.registryUnreadable && !this.registryDoubtful && !this.hotReadCorrupt
  }

  /** Records that the latest runtime read encountered unreadable or corrupt disk contents. */
  noteDiskReadCorrupt(): void {
    this.hotReadCorrupt = true
    this.registryDoubtful = true
    this.observationVersion += 1
  }

  /** Single observation entry point advancing ordering and expiring startup recovery on any differing bytes. */
  private recordDiskObservation(rawBytes: Buffer | null): void {
    this.observationVersion += 1
    if (
      this.startupCorruptRawBytes !== null &&
      !sameRawBytes(rawBytes, this.startupCorruptRawBytes)
    ) {
      this.startupCorruptRawBytes = null
    }
  }

  private canRecoverStartupCorrupt(rawBytes: Buffer | null): boolean {
    return (
      this.startupCorruptRawBytes !== null &&
      !this.startupCorruptQuarantined &&
      sameRawBytes(rawBytes, this.startupCorruptRawBytes)
    )
  }

  private isStartupRecoveryStillValid(): boolean {
    return this.startupCorruptRawBytes !== null
  }

  getDevice(deviceId: string): DeviceEntry | null {
    return this.rows.find((d) => d.deviceId === deviceId) ?? null
  }

  /** Changes memory only; the caller records it in `UnsavedDeviceChanges` for a later write. */
  showUnsaved(devices: DeviceEntry[]): void {
    this.rows = devices
  }

  saveOrLog(
    options: { durable?: boolean },
    action: string,
    before = this.rows,
    next = this.rows
  ): void {
    try {
      this.save(next, options, before)
    } catch (error) {
      console.error(`[runtime] Failed to ${action}:`, error)
    }
  }

  /** Auth checks see a disk removal (an admin revoke) within a second; `fresh` planners see it now. */
  adoptExternalEdits(options: { fresh?: boolean } = {}): void {
    // An unreadable load refuses everything until restart; there is nothing to merge into.
    if (this.registryUnreadable) {
      return
    }
    const external = this.writer.adoptExternalEdits(this.rows, options)
    if (!external) {
      return
    }
    this.recordDiskObservation(external.disk.rawBytes ?? null)
    if (!external.adopted) {
      this.noteDiskReadCorrupt()
      return
    }
    this.hotReadCorrupt = false
    this.registryDoubtful = this.registryLostRows || external.disk.doubtful
    if (!sameAdoptedRows(this.rows, external.adopted)) {
      this.applyAdoptedRows(external.adopted)
    }
  }

  /** Adopts an already-read disk snapshot while keeping doubtfulness and writer stat cache synchronized BEFORE listeners run. */
  adoptExternalDiskRead(disk: DeviceRegistryFileRead): void {
    this.recordDiskObservation(disk.rawBytes ?? null)
    // Invalidate sync stat cache so later sync reads never mistake an earlier file stamp for this async observation.
    this.writer.invalidateReadStamp()
    if (this.registryUnreadable || disk.unreadable || disk.corruptFilePending || disk.lostRows) {
      this.noteDiskReadCorrupt()
      return
    }
    // Synchronize evidence trust before publishing structural changes so sync peeks match async reads.
    this.hotReadCorrupt = false
    this.registryDoubtful = this.registryLostRows || disk.doubtful
    const adopted = mergeDeviceRegistrySave(this.rows, this.rows, disk, this.writer.getRemovedIds())
    if (!sameAdoptedRows(this.rows, adopted)) {
      this.applyAdoptedRows(adopted)
    }
  }

  private applyAdoptedRows(adopted: DeviceEntry[]): void {
    this.rows = adopted
    this.unsaved.invalidateBatches()
    this.sessionTokens.dropAllExcept(adopted)
    this.notices.publish(adopted)
  }

  private load(): void {
    const read = this.writer.read()
    this.registryUnreadable = read.unreadable
    this.registryDoubtful = read.doubtful
    this.registryLostRows = read.lostRows
    this.startupCorruptRawBytes = read.corruptFilePending ? (read.rawBytes ?? null) : null
    this.startupCorruptQuarantined = false
    this.observationVersion += 1
    this.rows = withoutEphemeralRows(read.devices)
    for (const device of this.rows) {
      if (
        device.token !== undefined &&
        (device.lastSeenAt === 0 || device.parentDeviceId !== undefined)
      ) {
        this.sessionTokens.keep(device.deviceId, device.token)
      }
    }
    // Drop dead session-only keys and migrate legacy plaintext bearer tokens to hashes on boot.
    if (this.rows.length !== read.devices.length || hasPlaintextTokens(this.rows)) {
      this.saveOrLog({ durable: true }, 'migrate device registry on startup', read.devices)
    }
    this.unsaved.seedLoadedSightingTimes(this.rows)
    this.notices.startFrom(this.rows)
  }

  // Persist before memory swap so failed writes cannot diverge authorization state.
  replaceRow(deviceId: string, update: (device: DeviceEntry) => DeviceEntry): boolean {
    const index = this.rows.findIndex((candidate) => candidate.deviceId === deviceId)
    if (index === -1) {
      return false
    }
    const nextDevices = this.rows.map((device, candidateIndex) =>
      candidateIndex === index ? update(device) : device
    )
    this.save(nextDevices)
    // False when the file had already lost the row: the update did not apply.
    return this.rows.some((candidate) => candidate.deviceId === deviceId)
  }

  private assertReadable(): void {
    if (this.registryUnreadable) {
      throw new Error(
        `Cannot read the device registry at ${this.registryPath}: the read failed. Refusing to overwrite it, which would revoke every paired device.`
      )
    }
  }

  /** Writes `devices` merged over the file as it is now; memory takes the result. */
  save(
    devices: readonly DeviceEntry[],
    options: { durable?: boolean } = {},
    before: readonly DeviceEntry[] = this.rows
  ): void {
    this.assertReadable()
    const savedGeneration = this.unsaved.newest
    let reconciled = false
    const reconcile = (written: DeviceEntry[], meta: DeviceRegistryPublishMeta): void => {
      if (reconciled) {
        return
      }
      reconciled = true
      this.hotReadCorrupt = false
      this.startupCorruptRawBytes = null
      // Propagate disk doubtfulness BEFORE publishing notices so sync checks match async reads.
      this.registryDoubtful = this.registryLostRows || meta.doubtful
      this.sessionTokens.dropAllExcept(written)
      this.unsaved.saved(savedGeneration, written)
      // Memory takes the write before listeners run, so a listener reads the devices it was told of.
      this.rows = written
      this.observationVersion += 1
      this.notices.publish(written)
    }
    let result: { persisted: DeviceEntry[]; meta: DeviceRegistryPublishMeta }
    try {
      result = this.writer.write(before, devices, {
        ...options,
        canRecoverStartupCorrupt: (rawBytes) => this.canRecoverStartupCorrupt(rawBytes),
        isStartupRecoveryStillValid: () => this.isStartupRecoveryStillValid(),
        onDiskObserved: (rawBytes) => this.recordDiskObservation(rawBytes),
        onStartupCorruptQuarantined: () => {
          this.startupCorruptQuarantined = true
        },
        // Strict writes may throw on post-rename dir sync; reconcile once before surfacing the error.
        onPublished: reconcile
      })
    } catch (error) {
      if (error instanceof DeviceRegistryDiskRefusalError) {
        this.noteDiskReadCorrupt()
      }
      throw error
    }
    reconcile(result.persisted, result.meta)
    this.rows = result.persisted
  }

  async saveDeferred(
    snapshotDevices: readonly DeviceEntry[],
    batch: DeviceFlushBatch
  ): Promise<'published' | 'stale'> {
    this.assertReadable()
    try {
      return await this.writer.writeAsync(snapshotDevices, snapshotDevices, {
        canRecoverStartupCorrupt: (rawBytes) => this.canRecoverStartupCorrupt(rawBytes),
        isStartupRecoveryStillValid: () => this.isStartupRecoveryStillValid(),
        onDiskObserved: (rawBytes) => this.recordDiskObservation(rawBytes),
        onStartupCorruptQuarantined: () => {
          this.startupCorruptQuarantined = true
        },
        isValid: () => this.unsaved.isCurrent(batch),
        onPublished: (persisted, meta) => {
          if (!this.unsaved.isCurrent(batch)) {
            return
          }
          const merged = mergeDeviceRegistrySave(
            snapshotDevices,
            this.rows,
            {
              devices: persisted,
              unreadable: false,
              doubtful: meta.doubtful,
              lostRows: false,
              corruptFilePending: false
            },
            this.writer.getRemovedIds()
          )
          this.hotReadCorrupt = false
          this.startupCorruptRawBytes = null
          this.registryDoubtful = this.registryLostRows || meta.doubtful
          this.rows = merged
          this.observationVersion += 1
          this.sessionTokens.dropAllExcept(merged)
          this.unsaved.flushed(batch, persisted)
          this.notices.publish(merged)
        }
      })
    } catch (error) {
      if (error instanceof DeviceRegistryDiskRefusalError) {
        this.noteDiskReadCorrupt()
      }
      throw error
    }
  }
}

function sameAdoptedRows(a: readonly DeviceEntry[], b: readonly DeviceEntry[]): boolean {
  if (a.length !== b.length) {
    return false
  }
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i]
    const right = b[i]
    if (
      left.deviceId !== right.deviceId ||
      left.scope !== right.scope ||
      left.name !== right.name ||
      left.lastSeenAt !== right.lastSeenAt ||
      left.tokenHash !== right.tokenHash ||
      left.devicePublicKeyB64 !== right.devicePublicKeyB64 ||
      left.credentialRevision !== right.credentialRevision ||
      left.parentDeviceId !== right.parentDeviceId ||
      left.forkedFrom !== right.forkedFrom ||
      left.ticket !== right.ticket ||
      left.bearerRetired !== right.bearerRetired ||
      !sameGrants(left, right.grants ?? [])
    ) {
      return false
    }
  }
  return true
}
