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
  /** Exact raw file text observed during this read (null when absent or unreadable), for single-read CAS saves. */
  raw?: string | null
  /** An unreadable registry must never be overwritten from this empty device list. */
  unreadable: boolean
  /** Unlisted devices may still exist after a current or previous parse failure. */
  doubtful: boolean
  /** This read itself dropped rows or could not parse: the list misses devices that exist. */
  lostRows: boolean
  /** A corrupt file must be set aside before the first rewrite. */
  corruptFilePending: boolean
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
  let raw: string | null = null
  let readError: unknown = null
  try {
    hardenExistingSecureFile(registryPath)
    raw = readFileSync(registryPath, 'utf-8')
  } catch (error) {
    readError = error
  }
  // Check quarantine copies AFTER reading so a concurrent quarantine-then-replace is always observed.
  const doubtful = corruptRegistryCopyExists(registryPath)
  if (readError !== null || raw === null) {
    return { ...classifyRegistryReadError(readError, doubtful), raw: null }
  }
  try {
    return { ...parseRegistryJsonText(raw, doubtful), raw }
  } catch (error) {
    return { ...classifyRegistryReadError(error, doubtful), raw }
  }
}

/** Async counterpart of `readDeviceRegistryFile` without sync filesystem calls on hot event paths. */
export async function readDeviceRegistryFileAsync(
  registryPath: string
): Promise<DeviceRegistryFileRead> {
  let raw: string | null = null
  let readError: unknown = null
  try {
    raw = await readFile(registryPath, 'utf-8')
  } catch (error) {
    readError = error
  }
  // Check quarantine copies AFTER reading so a concurrent quarantine-then-replace is always observed.
  const doubtful = await corruptRegistryCopyExistsAsync(registryPath)
  if (readError !== null || raw === null) {
    return { ...classifyRegistryReadError(readError, doubtful), raw: null }
  }
  try {
    return { ...parseRegistryJsonText(raw, doubtful), raw }
  } catch (error) {
    return { ...classifyRegistryReadError(error, doubtful), raw }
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
