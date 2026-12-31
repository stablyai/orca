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
  /** An unreadable registry must never be overwritten from this empty device list. */
  unreadable: boolean
  /** Unlisted devices may still exist after a current or previous parse failure. */
  doubtful: boolean
  /** This read itself dropped rows or could not parse: the list misses devices that exist. */
  lostRows: boolean
  /** A corrupt file must be set aside before the first rewrite. */
  corruptFilePending: boolean
}

export function readDeviceRegistryFile(registryPath: string): DeviceRegistryFileRead {
  // Quarantined copies block revocation verdicts until removed, even if no rewrite landed.
  const doubtful = corruptRegistryCopyExists(registryPath)
  try {
    hardenExistingSecureFile(registryPath)
    const parsed: unknown = JSON.parse(readFileSync(registryPath, 'utf-8'))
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
  } catch (error) {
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
}

/** Async counterpart of `readDeviceRegistryFile` without sync filesystem calls on hot event paths. */
export async function readDeviceRegistryFileAsync(
  registryPath: string
): Promise<DeviceRegistryFileRead> {
  const doubtful = await corruptRegistryCopyExistsAsync(registryPath)
  try {
    const parsed: unknown = JSON.parse(await readFile(registryPath, 'utf-8'))
    if (!Array.isArray(parsed)) {
      throw new Error('Device registry is not an array')
    }
    const devices = parsed
      .map(normalizeLoadedDeviceRow)
      .filter((device): device is DeviceEntry => device !== null)
    const droppedRows = devices.length !== parsed.length
    return {
      devices,
      unreadable: false,
      doubtful: doubtful || droppedRows,
      lostRows: droppedRows,
      corruptFilePending: droppedRows
    }
  } catch (error) {
    if (isFileMissing(error)) {
      return {
        devices: [],
        unreadable: false,
        doubtful,
        lostRows: false,
        corruptFilePending: false
      }
    }
    const unreadable = isUnreadableError(error)
    return {
      devices: [],
      unreadable,
      doubtful: true,
      lostRows: true,
      corruptFilePending: !unreadable
    }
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
