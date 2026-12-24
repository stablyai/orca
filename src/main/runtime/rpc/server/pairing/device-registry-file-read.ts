import { readFileSync } from 'node:fs'
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import {
  hardenExistingSecureFile,
  isUnreadableError
} from '../../../../../shared/secure-storage/secure-file'
import { corruptRegistryCopyExists } from './device-registry-corruption'
import {
  hasIndependentDraftWriter,
  isPairedRemoteClientDevice,
  type DeviceEntry
} from './device-entry'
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

/** Async read-only check before DeviceRegistry boots so startup PTYs see existing paired remote clients (#74772). */
export async function hasPersistedPairedRemoteClients(userDataPath: string): Promise<boolean> {
  try {
    const parsed: unknown = JSON.parse(
      await readFile(join(userDataPath, DEVICE_REGISTRY_FILENAME), 'utf-8')
    )
    if (!Array.isArray(parsed)) {
      return false
    }
    return parsed.some((raw) => {
      const device = normalizeLoadedDeviceRow(raw)
      return device !== null && device.ephemeral !== true && isPairedRemoteClientDevice(device)
    })
  } catch {
    return false
  }
}

// 本机浏览器也有独立的草稿库。磁盘状态无法确认时，不授予迁移资格。
export async function confirmsExclusiveDesktopDrafts(userDataPath: string): Promise<boolean> {
  try {
    const entries = await readdir(userDataPath)
    if (entries.some((name) => name.startsWith(`${DEVICE_REGISTRY_FILENAME}.corrupt-`))) {
      return false
    }
    const raw: unknown = JSON.parse(
      await readFile(join(userDataPath, DEVICE_REGISTRY_FILENAME), 'utf-8')
    )
    return (
      Array.isArray(raw) &&
      raw.every((row) => {
        const device = normalizeLoadedDeviceRow(row)
        return device !== null && !hasIndependentDraftWriter([device])
      })
    )
  } catch (error) {
    return isFileMissing(error)
  }
}
