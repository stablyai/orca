import { app } from 'electron'
import { createRequire } from 'node:module'
import { join } from 'node:path'

// macOS requires app-level CoreLocation authorization as well as Electron session grants.

type NativeLocationAccessStatus =
  | 'disabled'
  | 'not-determined'
  | 'restricted'
  | 'denied'
  | 'granted'

type MacLocationAccessAddon = {
  getAuthorizationStatus: () => unknown
  requestWhenInUseAuthorization: (
    callback: (status: unknown) => void,
    timeoutMs?: number
  ) => unknown
}

const DEFAULT_PROMPT_TIMEOUT_MS = 60_000
const requireNative = createRequire(import.meta.url)

let loaded = false
let cachedAddon: MacLocationAccessAddon | null = null
let inFlightRequest: Promise<boolean> | null = null

function parseNativeStatus(value: unknown): NativeLocationAccessStatus {
  switch (value) {
    case 'disabled':
    case 'not-determined':
    case 'restricted':
    case 'denied':
    case 'granted':
      return value
    default:
      return 'denied'
  }
}

function isMacLocationAccessAddon(value: unknown): value is MacLocationAccessAddon {
  return (
    typeof value === 'object' &&
    value !== null &&
    'getAuthorizationStatus' in value &&
    typeof value.getAuthorizationStatus === 'function' &&
    'requestWhenInUseAuthorization' in value &&
    typeof value.requestWhenInUseAuthorization === 'function'
  )
}

function getMacLocationAccessAddon(): MacLocationAccessAddon | null {
  if (process.platform !== 'darwin') {
    return null
  }
  if (!loaded) {
    loaded = true
    try {
      const addonPath = join(
        app.isPackaged ? process.resourcesPath : join(app.getAppPath(), 'out/native'),
        'orca_location_access.node'
      )
      const candidate: unknown = requireNative(addonPath)
      if (!isMacLocationAccessAddon(candidate)) {
        throw new Error('Missing CoreLocation addon exports')
      }
      cachedAddon = candidate
    } catch (error) {
      console.warn('[location-access] macOS CoreLocation addon unavailable:', error)
      cachedAddon = null
    }
  }
  return cachedAddon
}

function getSystemLocationAccessStatus(): NativeLocationAccessStatus | 'unavailable' {
  if (process.platform !== 'darwin') {
    return 'granted'
  }
  const addon = getMacLocationAccessAddon()
  if (!addon) {
    return 'unavailable'
  }
  try {
    return parseNativeStatus(addon.getAuthorizationStatus())
  } catch (error) {
    console.warn('[location-access] Failed to read macOS CoreLocation status:', error)
    return 'denied'
  }
}

export function hasSystemLocationAccess(): boolean {
  const status = getSystemLocationAccessStatus()
  return status === 'granted' || status === 'unavailable'
}

export async function requestSystemLocationAccess(): Promise<boolean> {
  if (process.platform !== 'darwin') {
    return true
  }
  const addon = getMacLocationAccessAddon()
  if (!addon) {
    return true
  }
  const current = getSystemLocationAccessStatus()
  if (current === 'granted') {
    return true
  }
  if (current !== 'not-determined') {
    return false
  }
  if (inFlightRequest) {
    return inFlightRequest
  }
  const request = new Promise<boolean>((resolve) => {
    let settled = false
    const settle = (granted: boolean): void => {
      if (settled) {
        return
      }
      settled = true
      resolve(granted)
    }
    try {
      const started = addon.requestWhenInUseAuthorization((nextStatus: unknown) => {
        settle(parseNativeStatus(nextStatus) === 'granted')
      }, DEFAULT_PROMPT_TIMEOUT_MS)
      if (started !== true) {
        settle(getSystemLocationAccessStatus() === 'granted')
      }
    } catch (error) {
      console.warn('[location-access] Failed to request macOS CoreLocation access:', error)
      settle(false)
    }
  }).finally(() => {
    if (inFlightRequest === request) {
      inFlightRequest = null
    }
  })
  inFlightRequest = request
  return request
}
