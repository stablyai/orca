// @vitest-environment happy-dom

import { afterEach, expect, it } from 'vitest'
import { SETTINGS_STORAGE_KEY } from '../web-storage'
import { getStoredSettings, writeStoredSettings } from './web-preferences-store'
import { WEB_DEFAULTS_COHORT_STORAGE_KEY } from './web-defaults-cohort'

afterEach(() => window.localStorage.clear())

it('migrates pre-v2 settings in the new cohort without changing explicit choices or fresh defaults', () => {
  window.localStorage.setItem(WEB_DEFAULTS_COHORT_STORAGE_KEY, 'new')
  window.localStorage.setItem(
    SETTINGS_STORAGE_KEY,
    JSON.stringify({ experimentalNewWorktreeCardStyle: true })
  )
  const migrated = getStoredSettings()
  expect(migrated.experimentalWorktreeCardV2).toBe(false)
  expect(migrated.worktreeCardStyleInSettings).toBe(true)
  expect(getStoredSettings().experimentalWorktreeCardV2).toBe(false)

  writeStoredSettings({
    ...migrated,
    experimentalWorktreeCardV2: true,
    worktreeCardStyleInSettings: false
  })
  expect(getStoredSettings().experimentalWorktreeCardV2).toBe(true)
  expect(getStoredSettings().worktreeCardStyleInSettings).toBe(false)

  window.localStorage.clear()
  const fresh = getStoredSettings()
  expect(fresh.experimentalWorktreeCardV2).toBe(true)
  writeStoredSettings(fresh)
  expect(getStoredSettings().experimentalWorktreeCardV2).toBe(true)
})
