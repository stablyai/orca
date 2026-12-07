import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'

export const BROWSER_USE_ENABLED_STORAGE_KEY = 'orca.browserUse.enabled'
export const BROWSER_USE_ENABLED_MIGRATED_STORAGE_KEY = 'orca.browserUse.enabled.migratedToSettings'

type BrowserUseStorageLike = Pick<Storage, 'getItem' | 'setItem'>

let migrationInFlight: Promise<void> | null = null

function defaultStorage(): BrowserUseStorageLike | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null
  } catch {
    return null
  }
}

export function markBrowserUseMigrationComplete(
  storage: BrowserUseStorageLike | null = defaultStorage()
): void {
  try {
    storage?.setItem(BROWSER_USE_ENABLED_MIGRATED_STORAGE_KEY, '1')
  } catch {
    // Ignore storage quota/availability errors.
  }
}

/**
 * One-time migration for upgrades from builds where Browser Use opt-out lived only in localStorage.
 * Persists `agentBrowserUseEnabled: false` to settings when legacy `'0'` is present.
 */
export function migrateLegacyBrowserUseOptOut(
  settings: Pick<GlobalSettings, 'agentBrowserUseEnabled'>,
  updateSettings: (updates: Partial<GlobalSettings>) => Promise<void>,
  storage: BrowserUseStorageLike | null = defaultStorage()
): Promise<void> {
  if (!storage) {
    return Promise.resolve()
  }
  let migrated: string | null
  let legacyValue: string | null
  try {
    migrated = storage.getItem(BROWSER_USE_ENABLED_MIGRATED_STORAGE_KEY)
    legacyValue = storage.getItem(BROWSER_USE_ENABLED_STORAGE_KEY)
  } catch {
    return Promise.resolve()
  }
  if (migrated === '1') {
    return Promise.resolve()
  }
  if (legacyValue !== '0' || settings.agentBrowserUseEnabled === false) {
    markBrowserUseMigrationComplete(storage)
    return Promise.resolve()
  }
  if (!migrationInFlight) {
    migrationInFlight = updateSettings({ agentBrowserUseEnabled: false })
      .then(() => {
        markBrowserUseMigrationComplete(storage)
      })
      .catch(() => {
        // Retry on next startup if settings persistence failed transiently.
      })
      .finally(() => {
        migrationInFlight = null
      })
  }
  return migrationInFlight
}
