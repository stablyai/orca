import { describe, expect, it, vi } from 'vitest'
import { updateSettings, type SettingsMutationOperations } from './settings-update'
import { getDefaultPersistedState } from '../../../shared/orca-profiles/constants'

function makeOperations(): SettingsMutationOperations {
  return {
    state: getDefaultPersistedState('/home/test'),
    bumpLocalWorktreeScanGeneration: vi.fn(),
    removeRetainedBlob: vi.fn(),
    scheduleSave: vi.fn(),
    notifySettingsChanged: vi.fn()
  }
}

describe('appRailCompactAutoHide sanitization', () => {
  it('stores a boolean opt-in as written', () => {
    const operations = makeOperations()
    updateSettings(operations, { appRailCompactAutoHide: true })
    expect(operations.state.settings.appRailCompactAutoHide).toBe(true)
    updateSettings(operations, { appRailCompactAutoHide: false })
    expect(operations.state.settings.appRailCompactAutoHide).toBe(false)
  })

  it('normalizes a non-boolean to false instead of storing it', () => {
    const operations = makeOperations()
    updateSettings(operations, JSON.parse('{"appRailCompactAutoHide":"yes"}'))
    expect(operations.state.settings.appRailCompactAutoHide).toBe(false)
  })
})
