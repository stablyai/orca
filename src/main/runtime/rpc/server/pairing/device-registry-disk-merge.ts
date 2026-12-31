import { statSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import {
  writeDurableSecureJsonFile,
  writeSecureFile,
  writeSecureJsonFile
} from '../../../../../shared/secure-storage/secure-file'
import { writeSecureFileAsync } from '../../../../../shared/secure-storage/secure-file-async-write'
import type { RuntimeDeviceGrant } from '../../callers/rpc-method-permission'
import type { DeviceEntry } from './device-entry'
import { stripPlaintextTokensForDisk } from './device-token-hash'
import { corruptRegistryBackupPath } from './device-registry-corruption'
import {
  readDeviceRegistryFile,
  sameRawBytes,
  type DeviceRegistryFileRead
} from './device-registry-file-read'
import { isFileMissing } from '../../../../../shared/errors/errno-code'

export type DeviceRegistryPublishMeta = {
  doubtful: boolean
}

/** Single shared store-coordination policy used identically by foreground and deferred registry writes. */
export type DeviceRegistryWritePolicy = {
  canRecoverStartupCorrupt: (rawBytes: Buffer | null) => boolean
  isStartupRecoveryStillValid: () => boolean
  onDiskObserved: (rawBytes: Buffer | null) => void
  onDiskRefused: () => void
  onStartupCorruptQuarantined: () => void
}

type PreparedWriteAttempt = {
  kind: 'ready'
  snapshotBytes: Buffer | null
  persisted: DeviceEntry[]
  doubtful: boolean
  isStartupRecovery: boolean
}

export class DeviceRegistryDiskRefusalError extends Error {
  constructor(
    readonly reason: 'unreadable' | 'corrupt',
    message: string,
    options?: ErrorOptions
  ) {
    super(message, options)
    this.name = 'DeviceRegistryDiskRefusalError'
  }
}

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
 *   unscanned (expirable, rotatable) offer. Only a date still to come, from a clock that was
 *   ahead, gives way to a real sighting.
 */
export function mergeDeviceRegistrySave(
  before: readonly DeviceEntry[],
  next: readonly DeviceEntry[],
  disk: DeviceRegistryFileRead,
  removed: ReadonlySet<string> = new Set()
): DeviceEntry[] {
  const known = new Set([...before.map((device) => device.deviceId), ...removed])
  const diskById = new Map(disk.devices.map((device) => [device.deviceId, device]))
  const diskGrantsById = diskGrantIntersectionById(disk.devices)
  const saving = new Set(next.map((device) => device.deviceId))
  return [
    ...next
      .filter((device) => diskById.has(device.deviceId) || !known.has(device.deviceId))
      .map((device) => {
        const diskRow = diskById.get(device.deviceId)
        if (!diskRow) {
          return device
        }
        return withReducedGrants(
          withLatestSighting(device, diskRow.lastSeenAt),
          diskGrantsById.get(device.deviceId)
        )
      }),
    ...disk.devices.filter((device) => !known.has(device.deviceId) && !saving.has(device.deviceId))
  ]
}

// Intersect grants across all valid disk copies of a deviceId so duplicate rows cannot restore revoked grants.
function diskGrantIntersectionById(
  devices: readonly DeviceEntry[]
): Map<string, ReadonlySet<RuntimeDeviceGrant>> {
  const map = new Map<string, Set<RuntimeDeviceGrant>>()
  for (const device of devices) {
    const grants = new Set(device.grants ?? [])
    const existing = map.get(device.deviceId)
    if (!existing) {
      map.set(device.deviceId, grants)
    } else {
      for (const grant of existing) {
        if (!grants.has(grant)) {
          existing.delete(grant)
        }
      }
    }
  }
  return map
}

// External disk edits may reduce grants on an existing row, never add privileges to it.
function withReducedGrants(
  device: DeviceEntry,
  diskGrants: ReadonlySet<RuntimeDeviceGrant> | undefined
): DeviceEntry {
  if (!diskGrants || !device.grants || device.grants.length === 0) {
    return device
  }
  const kept = device.grants.filter((grant) => diskGrants.has(grant))
  if (kept.length === device.grants.length) {
    return device
  }
  if (kept.length === 0) {
    const { grants: _dropped, ...rest } = device
    return rest
  }
  return { ...device, grants: kept }
}

/** Keeps in-memory rows (with grant reductions from valid disk rows) and newly added valid disk rows during startup quarantine recovery. */
function applyPartialDiskMerge(
  before: readonly DeviceEntry[],
  next: readonly DeviceEntry[],
  diskDevices: readonly DeviceEntry[],
  removed: ReadonlySet<string>
): DeviceEntry[] {
  if (diskDevices.length === 0) {
    return [...next]
  }
  const known = new Set([...before.map((device) => device.deviceId), ...removed])
  const saving = new Set(next.map((device) => device.deviceId))
  const diskGrantsById = diskGrantIntersectionById(diskDevices)
  return [
    ...next.map((device) =>
      known.has(device.deviceId)
        ? withReducedGrants(device, diskGrantsById.get(device.deviceId))
        : device
    ),
    ...diskDevices.filter((device) => !known.has(device.deviceId) && !saving.has(device.deviceId))
  ]
}

function withLatestSighting(device: DeviceEntry, diskLastSeenAt: number | undefined): DeviceEntry {
  if (diskLastSeenAt === undefined || diskLastSeenAt <= device.lastSeenAt) {
    return device
  }
  return device.lastSeenAt > 0 && diskLastSeenAt > Date.now()
    ? device
    : { ...device, lastSeenAt: diskLastSeenAt }
}

/**
 * Writes saves merged over the file as it is now (atomically, through the secure-file stage and
 * rename). Remembers every id this process removed, recorded before the write so a failed save
 * (such as the load-time cleanup of session-only rows) still counts: a stale writer putting one of
 * those back must not get it re-adopted. Unreadable or runtime-corrupted files refuse overwrite
 * rather than writing stale memory over another writer's changes.
 */
export class DeviceRegistryWriter {
  private readonly removedIds = new Set<string>()
  /** Stat identity of the file when this process last read it; null forces the next re-read. */
  private readStamp: string | null = null
  private checkedAt = Number.NEGATIVE_INFINITY

  constructor(private readonly registryPath: string) {}

  getRemovedIds(): ReadonlySet<string> {
    return this.removedIds
  }

  invalidateReadStamp(): void {
    this.readStamp = null
  }

  /** Stamped before reading, so a write landing during the read is caught by the next check. */
  read(): DeviceRegistryFileRead {
    this.readStamp = fileStamp(this.registryPath)
    return readDeviceRegistryFile(this.registryPath)
  }

  /**
   * Reads the file when another writer changed it since our last read and returns the raw read plus
   * merged rows (null `adopted` when unreadable/corrupt), else null when unchanged or rate-limited.
   */
  adoptExternalEdits(
    current: readonly DeviceEntry[],
    options: { fresh?: boolean } = {}
  ): { disk: DeviceRegistryFileRead; adopted: DeviceEntry[] | null } | null {
    const now = performance.now()
    if (
      !options.fresh &&
      this.readStamp !== null &&
      now - this.checkedAt < EXTERNAL_EDIT_CHECK_INTERVAL_MS
    ) {
      return null
    }
    this.checkedAt = now
    if (!options.fresh && fileStamp(this.registryPath) === this.readStamp) {
      return null
    }
    const disk = this.read()
    const adopted =
      disk.unreadable || disk.corruptFilePending || disk.lostRows
        ? null
        : mergeDeviceRegistrySave(current, current, disk, this.removedIds)
    return { disk, adopted }
  }

  /**
   * Returns what was written. Security transitions pass `durable`. Ordinary writes use compatible
   * durability (fsync before rename, degrading only on explicit unsupported sync codes). The merge
   * is published only if the file is still exactly what it was read from (compare-and-swap);
   * otherwise another writer landed in between, so the save re-reads and re-merges.
   */
  write(
    before: readonly DeviceEntry[],
    next: readonly DeviceEntry[],
    options: {
      durable?: boolean
      policy?: DeviceRegistryWritePolicy
      onPublished?: (published: DeviceEntry[], meta: DeviceRegistryPublishMeta) => void
    } = {}
  ): { persisted: DeviceEntry[]; meta: DeviceRegistryPublishMeta } {
    this.recordRemovals(before, next)
    // Stat after our rename can't tell our write from one right after it; re-read once instead.
    this.readStamp = null
    for (let attempt = 1; ; attempt++) {
      const lastAttempt = attempt >= MAX_WRITE_ATTEMPTS
      const prepared = this.prepareWriteAttempt(before, next, options.policy, lastAttempt)
      if (prepared.kind === 'torn') {
        sleepSync(TORN_READ_RETRY_MS)
        continue
      }
      const result: { outcome: 'publish' | 'conflict' | 'corrupt_refused' } = {
        outcome: 'conflict'
      }
      const meta: DeviceRegistryPublishMeta = { doubtful: prepared.doubtful }
      const shouldPublish = (): boolean => {
        result.outcome = this.evaluatePublication(prepared, meta, options.policy)
        return result.outcome === 'publish'
      }
      const onPublished = (): void => {
        this.readStamp = null
        options.onPublished?.(prepared.persisted, meta)
      }
      if (options.durable) {
        writeDurableSecureJsonFile(this.registryPath, prepared.persisted, {
          shouldPublish,
          onPublished
        })
      } else {
        writeSecureJsonFile(this.registryPath, prepared.persisted, {
          durable: 'compatible',
          shouldPublish,
          onPublished
        })
      }
      if (result.outcome === 'publish') {
        return { persisted: prepared.persisted, meta }
      }
      if (result.outcome === 'corrupt_refused') {
        throw new DeviceRegistryDiskRefusalError(
          'corrupt',
          `Cannot save device registry at ${this.registryPath}: startup corrupt file changed before publication; refusing to overwrite until repaired.`
        )
      }
      if (lastAttempt) {
        throw new Error(
          `Device registry at ${this.registryPath} changed concurrently across ${MAX_WRITE_ATTEMPTS} save attempts.`
        )
      }
    }
  }

  /** Deferred sighting/label flush: stages and syncs off the serving thread, sharing the exact publication gate as foreground writes. */
  async writeAsync(
    before: readonly DeviceEntry[],
    next: readonly DeviceEntry[],
    options: {
      policy?: DeviceRegistryWritePolicy
      isValid: () => boolean
      onPublished: (published: DeviceEntry[], meta: DeviceRegistryPublishMeta) => void
    }
  ): Promise<'published' | 'stale'> {
    for (let attempt = 1; ; attempt++) {
      if (!options.isValid()) {
        return 'stale'
      }
      const lastAttempt = attempt >= MAX_WRITE_ATTEMPTS
      const prepared = this.prepareWriteAttempt(before, next, options.policy, lastAttempt)
      if (prepared.kind === 'torn') {
        await delay(TORN_READ_RETRY_MS)
        continue
      }
      const result: { outcome: 'published' | 'stale' | 'conflict' | 'corrupt_refused' } = {
        outcome: 'conflict'
      }
      const meta: DeviceRegistryPublishMeta = { doubtful: prepared.doubtful }
      await writeSecureFileAsync(this.registryPath, JSON.stringify(prepared.persisted, null, 2), {
        durable: 'compatible',
        shouldPublish: () => {
          if (!options.isValid()) {
            result.outcome = 'stale'
            return false
          }
          const decision = this.evaluatePublication(prepared, meta, options.policy)
          if (decision === 'publish') {
            return true
          }
          result.outcome = decision
          return false
        },
        onPublished: () => {
          result.outcome = 'published'
          this.readStamp = null
          options.onPublished(prepared.persisted, meta)
        }
      })
      if (result.outcome === 'published' || result.outcome === 'stale') {
        return result.outcome
      }
      if (result.outcome === 'corrupt_refused') {
        throw new DeviceRegistryDiskRefusalError(
          'corrupt',
          `Cannot save device registry at ${this.registryPath}: startup corrupt file changed before publication; refusing to overwrite until repaired.`
        )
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
  }

  /** Single publication decision shared by foreground and deferred writers right before rename. */
  private evaluatePublication(
    prepared: PreparedWriteAttempt,
    meta: DeviceRegistryPublishMeta,
    policy?: DeviceRegistryWritePolicy
  ): 'publish' | 'conflict' | 'corrupt_refused' {
    const live = readDeviceRegistryFile(this.registryPath)
    policy?.onDiskObserved(live.rawBytes ?? null)
    if (prepared.isStartupRecovery && !policy?.isStartupRecoveryStillValid()) {
      policy?.onDiskRefused()
      return 'corrupt_refused'
    }
    if (live.unreadable || !sameRawBytes(live.rawBytes ?? null, prepared.snapshotBytes)) {
      return 'conflict'
    }
    meta.doubtful = prepared.doubtful || live.doubtful
    return 'publish'
  }

  private prepareWriteAttempt(
    before: readonly DeviceEntry[],
    next: readonly DeviceEntry[],
    policy: DeviceRegistryWritePolicy | undefined,
    lastAttempt: boolean
  ): { kind: 'torn' } | PreparedWriteAttempt {
    const disk = readDeviceRegistryFile(this.registryPath)
    const snapshotBytes = disk.rawBytes ?? null
    // Advance observation ordering and expire startup recovery on any differing bytes before any early return.
    policy?.onDiskObserved(snapshotBytes)
    if (disk.corruptFilePending && !lastAttempt) {
      const recheck = readDeviceRegistryFile(this.registryPath)
      const recheckBytes = recheck.rawBytes ?? null
      policy?.onDiskObserved(recheckBytes)
      if (!recheck.unreadable && !sameRawBytes(recheckBytes, snapshotBytes)) {
        // Still being written by someone else; a torn read proves nothing, so wait and re-read.
        return { kind: 'torn' }
      }
    }
    if (disk.unreadable) {
      // Record trust refusal synchronously at the point of refusal so delayed promise settlement cannot overwrite newer healthy evidence.
      policy?.onDiskRefused()
      throw new DeviceRegistryDiskRefusalError(
        'unreadable',
        `Cannot save device registry at ${this.registryPath}: the file on disk is unreadable.`
      )
    }
    // Startup quarantine recovery applies once to the exact corrupt bytes observed at startup, re-checked until publish.
    const isStartupRecovery =
      disk.corruptFilePending && (policy?.canRecoverStartupCorrupt(snapshotBytes) ?? false)
    if (disk.corruptFilePending && !isStartupRecovery) {
      policy?.onDiskRefused()
      throw new DeviceRegistryDiskRefusalError(
        'corrupt',
        `Cannot save device registry at ${this.registryPath}: file on disk became corrupt; refusing to overwrite until repaired.`
      )
    }
    let doubtful = disk.doubtful
    if (isStartupRecovery) {
      // Atomically persist the exact approved bytes with platform-aware owner-only permissions before marking backup complete.
      try {
        if (!snapshotBytes) {
          throw new Error('Missing startup corrupt bytes')
        }
        writeSecureFile(corruptRegistryBackupPath(this.registryPath), snapshotBytes, {
          durable: 'compatible'
        })
      } catch (error) {
        policy?.onDiskRefused()
        throw new DeviceRegistryDiskRefusalError(
          'corrupt',
          `Cannot save device registry at ${this.registryPath}: failed to back up startup corrupt file; refusing to overwrite.`,
          { cause: error }
        )
      }
      doubtful = true
      policy?.onStartupCorruptQuarantined()
    }
    const merged = disk.corruptFilePending
      ? applyPartialDiskMerge(before, next, disk.devices, this.removedIds)
      : mergeDeviceRegistrySave(before, next, disk, this.removedIds)
    return {
      kind: 'ready',
      snapshotBytes,
      persisted: merged.map(stripPlaintextTokensForDisk),
      doubtful,
      isStartupRecovery
    }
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
    return isFileMissing(error) ? 'missing' : 'unstattable'
  }
}
