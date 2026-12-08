import { describe, expect, it } from 'vitest'
import { getDefaultPersistedState } from '../../../shared/orca-profiles/constants'
import { normalizeFileLinkOpenPlacement } from '../../../shared/file-links/file-link-open-placement'
import { updateSettings } from './settings-update'

function createOperations() {
  const state = getDefaultPersistedState('/profile')
  return {
    state,
    bumpLocalWorktreeScanGeneration: () => {},
    removeRetainedBlob: () => {},
    scheduleSave: () => {},
    notifySettingsChanged: () => {}
  }
}

describe('fileLinkOpenPlacement setting', () => {
  it('defaults new profiles to split and normalizes unknown values to split', () => {
    const state = getDefaultPersistedState('/profile')
    expect(state.settings.fileLinkOpenPlacement).toBe('split')
    expect(normalizeFileLinkOpenPlacement(undefined)).toBe('split')
    expect(normalizeFileLinkOpenPlacement('current-group')).toBe('current-group')
    expect(normalizeFileLinkOpenPlacement('split')).toBe('split')
    expect(normalizeFileLinkOpenPlacement('invalid')).toBe('split')
    expect(normalizeFileLinkOpenPlacement(42)).toBe('split')
  })

  it('persists valid updates and sanitizes invalid writes to split', () => {
    const operations = createOperations()
    updateSettings(operations, { fileLinkOpenPlacement: 'current-group' })
    expect(operations.state.settings.fileLinkOpenPlacement).toBe('current-group')

    updateSettings(operations, JSON.parse('{"fileLinkOpenPlacement":"unexpected"}'))
    expect(operations.state.settings.fileLinkOpenPlacement).toBe('split')
  })
})
