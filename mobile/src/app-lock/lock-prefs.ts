import AsyncStorage from '@react-native-async-storage/async-storage'

const ENABLED_KEY = 'orca:appLock:enabled'
const DELAY_KEY = 'orca:appLock:delayMs'

/** How long the app may sit in the background before it asks for the phone's credential. */
export type AppLockPrefs = {
  readonly enabled: boolean
  readonly delayMs: number
}

const MINUTE = 60_000
const DEFAULT_DELAY_MS = 5 * MINUTE

/** The delays the settings screen offers, in the order it lists them. */
export const APP_LOCK_DELAYS = [0, MINUTE, DEFAULT_DELAY_MS, 15 * MINUTE] as const

export const DEFAULT_APP_LOCK_PREFS: AppLockPrefs = {
  enabled: false,
  delayMs: DEFAULT_DELAY_MS
}

export function isAppLockDelay(value: number): boolean {
  return APP_LOCK_DELAYS.some((delay) => delay === value)
}

// Reads fail to "off": a phone that cannot read its own preferences must open, not present a lock
// nobody can clear. The gate serialises the failure with every other read, so there is no flicker.
let cached: AppLockPrefs | null = null

/** The last read preferences, or null before the first read. Lets the lock decide without a disk read. */
export function cachedAppLockPrefs(): AppLockPrefs | null {
  return cached
}

export async function loadAppLockPrefs(): Promise<AppLockPrefs> {
  try {
    const [[, enabled], [, delay]] = await AsyncStorage.multiGet([ENABLED_KEY, DELAY_KEY])
    const delayMs = delay === null ? Number.NaN : Number(delay)
    const prefs = {
      enabled: enabled === 'true',
      delayMs: isAppLockDelay(delayMs) ? delayMs : DEFAULT_DELAY_MS
    }
    cached = prefs
    return prefs
  } catch {
    return cached ?? DEFAULT_APP_LOCK_PREFS
  }
}

export async function saveAppLockEnabled(enabled: boolean): Promise<void> {
  cached = { ...(cached ?? DEFAULT_APP_LOCK_PREFS), enabled }
  await AsyncStorage.setItem(ENABLED_KEY, String(enabled))
}

export async function saveAppLockDelay(delayMs: number): Promise<void> {
  cached = { ...(cached ?? DEFAULT_APP_LOCK_PREFS), delayMs }
  await AsyncStorage.setItem(DELAY_KEY, String(delayMs))
}
