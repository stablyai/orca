import { readFileSync, statSync } from 'node:fs'
import { writeDurableSecureJsonFile } from '../../../../../shared/secure-storage/secure-file'
import { writeSecureFileAsync } from '../../../../../shared/secure-storage/secure-file-async-write'
import type { DeviceEntry } from './device-entry'
import { stripPlaintextTokensForDisk } from './device-token-hash'
import { isMissingFileError, quarantineCorruptRegistry } from './device-registry-corruption'
import { readDeviceRegistryFile, type DeviceRegistryFileRead } from './device-registry-file-read'

// Phones recheck auth on every frame and request; one stat a second bounds a disk revoke's lag.
const EXTERNAL_EDIT_CHECK_INTERVAL_MS = 1000
// Another writer landed between our read and rename: re-read and re-merge, a few times at most.
const MAX_WRITE_ATTEMPTS = 5
// Non-atomic external writers (an admin's script) can be caught mid-write; give them a moment.
const TORN_READ_RETRY_MS = 25

/**
 * What a save may write over the file as it is now on disk. Another writer (an admin removing a
 * device, the pairing CLI adding one) may have changed it since this process loaded it, so:
 * - a row this process knew of that is gone from disk stays gone, never resurrected from memory;
 * - rows this save adds, and this save's version of rows still on disk, are kept;
 * - rows that appeared on disk since are kept, unless this process ever removed them: `removed`
 *   holds those ids, so a stale writer putting a revoked row back can't get it adopted;
 * - a sighting never goes backwards, so a stale writer cannot turn a paired row back into an
 *   unscanned (expirable, rotatable) offer.
 */
export function mergeDeviceRegistrySave(
  before: readonly DeviceEntry[],
  next: readonly DeviceEntry[],
  disk: DeviceRegistryFileRead,
  removed: ReadonlySet<string> = new Set()
): DeviceEntry[] {
  const known = new Set([...before.map((device) => device.deviceId), ...removed])
  const onDisk = new Set(disk.devices.map((device) => device.deviceId))
  const saving = new Set(next.map((device) => device.deviceId))
  const diskLastSeen = new Map(disk.devices.map((device) => [device.deviceId, device.lastSeenAt]))
  return [
    ...next
      .filter((device) => onDisk.has(device.deviceId) || !known.has(device.deviceId))
      .map((device) => withLatestSighting(device, diskLastSeen.get(device.deviceId))),
    ...disk.devices.filter((device) => !known.has(device.deviceId) && !saving.has(device.deviceId))
  ]
}

function withLatestSighting(device: DeviceEntry, diskLastSeenAt: number | undefined): DeviceEntry {
  return diskLastSeenAt !== undefined && diskLastSeenAt > device.lastSeenAt
    ? { ...device, lastSeenAt: diskLastSeenAt }
    : device
}

/**
 * Writes saves merged over the file as it is now (atomically, through the secure-file stage and
 * rename). Remembers every id this process removed, recorded before the write so a failed save
 * (such as the load-time cleanup of session-only rows) still counts: a stale writer putting one of
 * those back must not get it re-adopted. A file that became unreadable or corrupt proves nothing
 * about removals, so then the save is written as is.
 */
export class DeviceRegistryWriter {
  private readonly removedIds = new Set<string>()
  /** Stat identity of the file when this process last read it; null forces the next re-read. */
  private readStamp: string | null = null
  private checkedAt = Number.NEGATIVE_INFINITY

  constructor(private readonly registryPath: string) {}

  /** Stamped before reading, so a write landing during the read is caught by the next check. */
  read(): DeviceRegistryFileRead {
    this.readStamp = fileStamp(this.registryPath)
    return readDeviceRegistryFile(this.registryPath)
  }

  /**
   * `current` merged over the file when another writer changed it since this process last read it,
   * else null. Stats at most once per interval unless `fresh` or right after our own save. An
   * unreadable or corrupt file proves nothing about removals, so it changes nothing.
   */
  adoptExternalEdits(
    current: readonly DeviceEntry[],
    options: { fresh?: boolean } = {}
  ): DeviceEntry[] | null {
    const now = performance.now()
    if (
      !options.fresh &&
      this.readStamp !== null &&
      now - this.checkedAt < EXTERNAL_EDIT_CHECK_INTERVAL_MS
    ) {
      return null
    }
    this.checkedAt = now
    if (fileStamp(this.registryPath) === this.readStamp) {
      return null
    }
    const disk = this.read()
    return disk.unreadable || disk.corruptFilePending
      ? null
      : mergeDeviceRegistrySave(current, current, disk, this.removedIds)
  }

  /**
   * Returns what was written. Every replacement is durably synced before publish. The merge is
   * published only if the file is still exactly what it was read from (compare-and-swap);
   * otherwise another writer landed in between, so the save re-reads and re-merges. Without that,
   * a save that read the file before an admin's revoke and renamed after it would put the revoked
   * row back.
   */
  write(
    before: readonly DeviceEntry[],
    next: readonly DeviceEntry[],
    options: { backupCorrupt?: boolean; onCorruptBackedUp?: () => void } = {}
  ): DeviceEntry[] {
    this.recordRemovals(before, next)
    let backedUpCorrupt = false
    for (let attempt = 1; ; attempt++) {
      const lastAttempt = attempt >= MAX_WRITE_ATTEMPTS
      const prepared = this.prepareAttempt(before, next, lastAttempt, backedUpCorrupt, options)
      if (prepared.kind === 'retry-torn') {
        // Still being written by someone else; a torn read proves nothing, so wait and re-read.
        sleepSync(TORN_READ_RETRY_MS)
        continue
      }
      backedUpCorrupt = prepared.backedUpCorrupt
      let unchanged = true
      let published = false
      try {
        writeDurableSecureJsonFile(this.registryPath, prepared.persisted, {
          // Check before the rename (and each Windows retry); never publish over a superseded snapshot.
          shouldPublish: () => (unchanged = prepared.isUnchanged()),
          onPublished: () => {
            published = true
          }
        })
      } catch (error) {
        if (!published) {
          throw error
        }
        console.error(
          `[runtime] Device registry published at ${this.registryPath}, but post-rename sync failed:`,
          error
        )
      }
      if (unchanged) {
        return prepared.persisted
      }
      if (lastAttempt) {
        throw new Error(
          `Device registry at ${this.registryPath} changed concurrently across ${MAX_WRITE_ATTEMPTS} save attempts.`
        )
      }
    }
  }

  /** Async durable write for deferred flushes so slow file/directory sync stays off the event loop. */
  async writeAsync(
    before: readonly DeviceEntry[],
    next: readonly DeviceEntry[],
    options: {
      backupCorrupt?: boolean
      onCorruptBackedUp?: () => void
      shouldStillPublish?: () => boolean
    } = {}
  ): Promise<DeviceEntry[] | null> {
    this.recordRemovals(before, next)
    let backedUpCorrupt = false
    for (let attempt = 1; ; attempt++) {
      if (options.shouldStillPublish && !options.shouldStillPublish()) {
        return null
      }
      const lastAttempt = attempt >= MAX_WRITE_ATTEMPTS
      const prepared = this.prepareAttempt(before, next, lastAttempt, backedUpCorrupt, options)
      if (prepared.kind === 'retry-torn') {
        await new Promise((resolve) => setTimeout(resolve, TORN_READ_RETRY_MS))
        continue
      }
      backedUpCorrupt = prepared.backedUpCorrupt
      let unchanged = true
      let superseded = false
      let published = false
      try {
        await writeSecureFileAsync(this.registryPath, JSON.stringify(prepared.persisted, null, 2), {
          durable: true,
          shouldPublish: () => {
            if (options.shouldStillPublish && !options.shouldStillPublish()) {
              superseded = true
              return false
            }
            return (unchanged = prepared.isUnchanged())
          },
          onPublished: () => {
            published = true
          }
        })
      } catch (error) {
        if (!published) {
          throw error
        }
        console.error(
          `[runtime] Device registry published at ${this.registryPath}, but post-rename sync failed:`,
          error
        )
      }
      if (superseded) {
        return null
      }
      if (unchanged) {
        return prepared.persisted
      }
      if (lastAttempt) {
        throw new Error(
          `Device registry at ${this.registryPath} changed concurrently across ${MAX_WRITE_ATTEMPTS} save attempts.`
        )
      }
    }
  }

  private recordRemovals(before: readonly DeviceEntry[], next: readonly DeviceEntry[]): void {
    const saving = new Set(next.map((device) => device.deviceId))
    for (const { deviceId } of before) {
      if (!saving.has(deviceId)) {
        this.removedIds.add(deviceId)
      }
    }
    // Stat after our rename can't tell our write from one right after it; re-read once instead.
    this.readStamp = null
  }

  private prepareAttempt(
    before: readonly DeviceEntry[],
    next: readonly DeviceEntry[],
    lastAttempt: boolean,
    backedUpCorrupt: boolean,
    options: { backupCorrupt?: boolean; onCorruptBackedUp?: () => void }
  ):
    | { kind: 'retry-torn' }
    | {
        kind: 'ready'
        persisted: DeviceEntry[]
        backedUpCorrupt: boolean
        isUnchanged: () => boolean
      } {
    const snapshot = readRawRegistry(this.registryPath)
    const disk = readDeviceRegistryFile(this.registryPath)
    if (
      disk.corruptFilePending &&
      !lastAttempt &&
      snapshot !== readRawRegistry(this.registryPath)
    ) {
      return { kind: 'retry-torn' }
    }
    let nextBackedUp = backedUpCorrupt
    if (options.backupCorrupt && !nextBackedUp) {
      if (disk.unreadable) {
        throw new Error(
          `Cannot back up the corrupt device registry at ${this.registryPath}: the file is unreadable.`
        )
      }
      if (disk.corruptFilePending) {
        quarantineCorruptRegistry(this.registryPath)
        nextBackedUp = true
        options.onCorruptBackedUp?.()
      }
    }
    const merged =
      disk.unreadable || disk.corruptFilePending
        ? [...next]
        : mergeDeviceRegistrySave(before, next, disk, this.removedIds)
    return {
      kind: 'ready',
      persisted: merged.map(stripPlaintextTokensForDisk),
      backedUpCorrupt: nextBackedUp,
      isUnchanged: () => readRawRegistry(this.registryPath) === snapshot
    }
  }

  mergeOverPublished(
    before: readonly DeviceEntry[],
    next: readonly DeviceEntry[],
    published: readonly DeviceEntry[]
  ): DeviceEntry[] {
    return mergeDeviceRegistrySave(
      before,
      next,
      {
        devices: [...published],
        unreadable: false,
        doubtful: false,
        lostRows: false,
        corruptFilePending: false
      },
      this.removedIds
    )
  }
}

/** Raw file text for compare-and-swap; null when absent, and a marker no file can equal when unreadable. */
function readRawRegistry(registryPath: string): string | null {
  try {
    return readFileSync(registryPath, 'utf-8')
  } catch (error) {
    return isMissingFileError(error) ? null : `\u0000unreadable:${String(error)}`
  }
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

function fileStamp(registryPath: string): string {
  try {
    const stat = statSync(registryPath, { bigint: true })
    return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`
  } catch (error) {
    // Never equal to a real stamp, so the file appearing or vanishing is noticed.
    return isMissingFileError(error) ? 'missing' : 'unstattable'
  }
}
