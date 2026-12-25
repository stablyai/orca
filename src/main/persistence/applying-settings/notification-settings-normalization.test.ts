import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getDefaultNotificationSettings } from '../../../shared/notifications/notification-settings-defaults'
import {
  closeTestStores,
  createStore,
  readPersistedState,
  testState
} from '../persistence-test-harness'
import {
  normalizeNotificationSettings,
  persistedNotificationSettingsRepaired
} from './onboarding-normalization'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: { isEncryptionAvailable: () => false }
}))

describe('notification settings normalization for menuBarUnreadCount', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-menu-bar-notif-'))
  })

  afterEach(async () => {
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  it('defaults menuBarUnreadCount to false, rejects non-booleans, and avoids upgrade-time repair writes when absent', () => {
    const defaults = getDefaultNotificationSettings()
    expect(defaults.menuBarUnreadCount).toBe(false)

    // Existing profiles lacking menuBarUnreadCount normalize to false without marking the profile repaired.
    const { menuBarUnreadCount: _omitted, ...legacyDisk } = defaults
    const normalizedLegacy = normalizeNotificationSettings(legacyDisk)
    expect(normalizedLegacy.menuBarUnreadCount).toBe(false)
    expect(persistedNotificationSettingsRepaired(legacyDisk, normalizedLegacy)).toBe(false)

    // Explicit boolean true is preserved.
    const enabled = normalizeNotificationSettings({ ...defaults, menuBarUnreadCount: true })
    expect(enabled.menuBarUnreadCount).toBe(true)
    expect(
      persistedNotificationSettingsRepaired({ ...defaults, menuBarUnreadCount: true }, enabled)
    ).toBe(false)

    // Non-boolean disk value repairs back to false and triggers a repair write.
    const corrupt = { ...defaults, menuBarUnreadCount: 'true' }
    const normalizedCorrupt = normalizeNotificationSettings(corrupt)
    expect(normalizedCorrupt.menuBarUnreadCount).toBe(false)
    expect(persistedNotificationSettingsRepaired(corrupt, normalizedCorrupt)).toBe(true)
  })

  it('persists menuBarUnreadCount=true to profile-state.db and reloads it on next launch', async () => {
    const store = createStore()
    expect(store.getSettings().notifications.menuBarUnreadCount).toBe(false)

    store.updateSettings({
      notifications: {
        ...store.getSettings().notifications,
        menuBarUnreadCount: true
      }
    })
    await store.flushAsync()
    await closeTestStores()

    expect(readPersistedState().settings?.notifications?.menuBarUnreadCount).toBe(true)

    const reloaded = createStore()
    expect(reloaded.getSettings().notifications.menuBarUnreadCount).toBe(true)
  })
})
