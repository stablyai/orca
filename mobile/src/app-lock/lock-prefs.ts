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

// The last preferences a read confirmed. Kept apart from the shortcut so a failed read can be told
// from an explicit "off": the gate locks on a failure rather than trusting a default.
let cached: AppLockPrefs | null = null

/** The last confirmed preferences, or null before the first successful read. */
export function cachedAppLockPrefs(): AppLockPrefs | null {
  return cached
}

/** null means the read failed. An unset preference reads as off; only a real failure is null. */
export async function loadAppLockPrefs(): Promise<AppLockPrefs | null> {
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
    return null
  }
}

// The cache follows the write, never leads it: a failed save must not change what the gate reads.
export async function saveAppLockEnabled(enabled: boolean): Promise<void> {
  await AsyncStorage.setItem(ENABLED_KEY, String(enabled))
  cached = { ...(cached ?? DEFAULT_APP_LOCK_PREFS), enabled }
}

export async function saveAppLockDelay(delayMs: number): Promise<void> {
  await AsyncStorage.setItem(DELAY_KEY, String(delayMs))
  cached = { ...(cached ?? DEFAULT_APP_LOCK_PREFS), delayMs }
}
