import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  hardenExistingSecureFile,
  isUnreadableError
} from '../../../../../shared/secure-storage/secure-file'
import {
  corruptRegistryCopyExists,
  corruptRegistryCopyExistsAsync
} from './device-registry-corruption'
import { isPairedRemoteClientDevice, type DeviceEntry } from './device-entry'
import { withoutEphemeralRows } from './ephemeral-device-rows'
import { normalizeLoadedDeviceRow } from './device-registry-row-validation'
import { DEVICE_REGISTRY_FILENAME } from './mobile-pairing-files'
import { isFileMissing } from '../../../../../shared/errors/errno-code'

export type DeviceRegistryFileRead = {
  devices: DeviceEntry[]
  /** Exact raw file bytes observed during this read (null when absent or unreadable), for byte-exact CAS and recovery checks. */
  rawBytes?: Buffer | null
  /** An unreadable registry must never be overwritten from this empty device list. */
  unreadable: boolean
  /** Unlisted devices may still exist after a current or previous parse failure. */
  doubtful: boolean
  /** This read itself dropped rows or could not parse: the list misses devices that exist. */
  lostRows: boolean
  /** A corrupt file must be set aside before the first rewrite. */
  corruptFilePending: boolean
}

export function sameRawBytes(
  left: Buffer | null | undefined,
  right: Buffer | null | undefined
): boolean {
  const normalizedLeft = left ?? null
  const normalizedRight = right ?? null
  if (normalizedLeft === normalizedRight) {
    return true
  }
  if (normalizedLeft === null || normalizedRight === null) {
    return false
  }
  return normalizedLeft.equals(normalizedRight)
}

function parseRegistryJsonText(raw: string, doubtful: boolean): DeviceRegistryFileRead {
  const parsed: unknown = JSON.parse(raw)
  if (!Array.isArray(parsed)) {
    throw new Error('Device registry is not an array')
  }
  const devices = parsed
    .map(normalizeLoadedDeviceRow)
    .filter((device): device is DeviceEntry => device !== null)
  // Why: a dropped row may still be some client's credential; set the file aside like a corrupt one.
  const droppedRows = devices.length !== parsed.length
  return {
    devices,
    unreadable: false,
    doubtful: doubtful || droppedRows,
    lostRows: droppedRows,
    corruptFilePending: droppedRows
  }
}

function classifyRegistryReadError(error: unknown, doubtful: boolean): DeviceRegistryFileRead {
  if (isFileMissing(error)) {
    return {
      devices: [],
      unreadable: false,
      doubtful,
      lostRows: false,
      corruptFilePending: false
    }
  }
  // Permission failure is not emptiness; saving here could erase every paired credential.
  const unreadable = isUnreadableError(error)
  // Corruption cannot prove revocation to a keyed client.
  return {
    devices: [],
    unreadable,
    doubtful: true,
    lostRows: true,
    corruptFilePending: !unreadable
  }
}

export function readDeviceRegistryFile(registryPath: string): DeviceRegistryFileRead {
  let rawBytes: Buffer | null = null
  let readError: unknown = null
  try {
    hardenExistingSecureFile(registryPath)
    rawBytes = readFileSync(registryPath)
  } catch (error) {
    readError = error
  }
  // Check quarantine copies AFTER reading so a concurrent quarantine-then-replace is always observed.
  const doubtful = corruptRegistryCopyExists(registryPath)
  if (readError !== null || rawBytes === null) {
    return { ...classifyRegistryReadError(readError, doubtful), rawBytes: null }
  }
  try {
    return { ...parseRegistryJsonText(rawBytes.toString('utf-8'), doubtful), rawBytes }
  } catch (error) {
    return { ...classifyRegistryReadError(error, doubtful), rawBytes }
  }
}

/** Async counterpart of `readDeviceRegistryFile` without sync filesystem calls on hot event paths. */
export async function readDeviceRegistryFileAsync(
  registryPath: string
): Promise<DeviceRegistryFileRead> {
  let rawBytes: Buffer | null = null
  let readError: unknown = null
  try {
    rawBytes = await readFile(registryPath)
  } catch (error) {
    readError = error
  }
  // Check quarantine copies AFTER reading so a concurrent quarantine-then-replace is always observed.
  const doubtful = await corruptRegistryCopyExistsAsync(registryPath)
  if (readError !== null || rawBytes === null) {
    return { ...classifyRegistryReadError(readError, doubtful), rawBytes: null }
  }
  try {
    return { ...parseRegistryJsonText(rawBytes.toString('utf-8'), doubtful), rawBytes }
  } catch (error) {
    return { ...classifyRegistryReadError(error, doubtful), rawBytes }
  }
}

/** The saved list before DeviceRegistry boots, read-only; `readable` as in `DeviceRegistry.isReadable`. */
export async function readPersistedPairedDevices(
  userDataPath: string
): Promise<{ devices: DeviceEntry[]; readable: boolean }> {
  try {
    const parsed: unknown = JSON.parse(
      await readFile(join(userDataPath, DEVICE_REGISTRY_FILENAME), 'utf-8')
    )
    if (!Array.isArray(parsed)) {
      return { devices: [], readable: false }
    }
    const devices = parsed
      .map(normalizeLoadedDeviceRow)
      .filter((device): device is DeviceEntry => device !== null)
    return {
      devices: withoutEphemeralRows(devices),
      readable: devices.length === parsed.length
    }
  } catch (error) {
    return { devices: [], readable: isFileMissing(error) }
  }
}

/** Async read-only check before DeviceRegistry boots so startup PTYs see existing paired remote clients (#74772). */
export async function hasPersistedPairedRemoteClients(userDataPath: string): Promise<boolean> {
  return (await readPersistedPairedDevices(userDataPath)).devices.some(isPairedRemoteClientDevice)
}
