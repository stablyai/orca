import { describe, expect, it, vi } from 'vitest'
import {
  BROWSER_USE_ENABLED_MIGRATED_STORAGE_KEY,
  BROWSER_USE_ENABLED_STORAGE_KEY,
  migrateLegacyBrowserUseOptOut
} from './browser-use-setup-state'
import { runOnboardingFeatureSetup } from '@/components/onboarding/onboarding-feature-setup'

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial))
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value)
    },
    dump: () => Object.fromEntries(data)
  }
}

describe('browserUse legacy opt-out migration', () => {
  it('migrates legacy localStorage opt-out once and does not re-apply after re-enable', async () => {
    const storage = memoryStorage({ [BROWSER_USE_ENABLED_STORAGE_KEY]: '0' })
    const updateSettings = vi.fn(async () => {})

    await migrateLegacyBrowserUseOptOut({ agentBrowserUseEnabled: true }, updateSettings, storage)
    expect(updateSettings).toHaveBeenCalledTimes(1)
    expect(updateSettings).toHaveBeenCalledWith({ agentBrowserUseEnabled: false })
    expect(storage.getItem(BROWSER_USE_ENABLED_MIGRATED_STORAGE_KEY)).toBe('1')

    await migrateLegacyBrowserUseOptOut({ agentBrowserUseEnabled: true }, updateSettings, storage)
    expect(updateSettings).toHaveBeenCalledTimes(1)
  })

  it('retries on next boot if settings persistence fails', async () => {
    const storage = memoryStorage({ [BROWSER_USE_ENABLED_STORAGE_KEY]: '0' })
    const failingUpdate = vi.fn(async () => {
      throw new Error('ipc unavailable')
    })

    await migrateLegacyBrowserUseOptOut({ agentBrowserUseEnabled: true }, failingUpdate, storage)
    expect(storage.getItem(BROWSER_USE_ENABLED_MIGRATED_STORAGE_KEY)).toBeNull()

    const okUpdate = vi.fn(async () => {})
    await migrateLegacyBrowserUseOptOut({ agentBrowserUseEnabled: true }, okUpdate, storage)
    expect(okUpdate).toHaveBeenCalledWith({ agentBrowserUseEnabled: false })
    expect(storage.getItem(BROWSER_USE_ENABLED_MIGRATED_STORAGE_KEY)).toBe('1')
  })

  it('skips settings write when no legacy opt-out is present or setting is already false', async () => {
    const storageUnset = memoryStorage()
    const updateUnset = vi.fn(async () => {})
    await migrateLegacyBrowserUseOptOut({ agentBrowserUseEnabled: true }, updateUnset, storageUnset)
    expect(updateUnset).not.toHaveBeenCalled()
    expect(storageUnset.getItem(BROWSER_USE_ENABLED_MIGRATED_STORAGE_KEY)).toBe('1')

    const storageAlreadyOff = memoryStorage({ [BROWSER_USE_ENABLED_STORAGE_KEY]: '0' })
    const updateAlreadyOff = vi.fn(async () => {})
    await migrateLegacyBrowserUseOptOut(
      { agentBrowserUseEnabled: false },
      updateAlreadyOff,
      storageAlreadyOff
    )
    expect(updateAlreadyOff).not.toHaveBeenCalled()
    expect(storageAlreadyOff.getItem(BROWSER_USE_ENABLED_MIGRATED_STORAGE_KEY)).toBe('1')
  })

  it('persists browserUse opt-out from onboarding feature setup', async () => {
    const storage = memoryStorage()
    const setBrowserUseEnabled = vi.fn(async () => {})

    await runOnboardingFeatureSetup(
      {
        browserUse: false,
        computerUse: false,
        orchestration: false,
        linearTickets: false
      },
      {
        getComputerUsePermissionStatus: vi.fn(),
        openComputerUsePermissionSetup: vi.fn(),
        setStorageItem: storage.setItem,
        removeStorageItem: vi.fn(),
        notifyOrchestrationStateChanged: vi.fn(),
        setBrowserUseEnabled
      }
    )

    expect(setBrowserUseEnabled).toHaveBeenCalledWith(false)
    expect(storage.getItem(BROWSER_USE_ENABLED_STORAGE_KEY)).toBe('0')
    expect(storage.getItem(BROWSER_USE_ENABLED_MIGRATED_STORAGE_KEY)).toBe('1')
  })
})
