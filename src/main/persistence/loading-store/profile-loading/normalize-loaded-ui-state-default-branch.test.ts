import { describe, expect, it } from 'vitest'
import { normalizeLoadedUiState } from './normalize-loaded-ui-state'
import { getDefaultPersistedState } from '../../../../shared/orca-profiles/constants'

describe('normalizeLoadedUiState default-branch migration on-disk shapes (R2)', () => {
  it('never re-hides a profile that answered Show or turned hide off under #54337', () => {
    const defaults = getDefaultPersistedState('/tmp')

    // Exact on-disk shape left after answering Show under #54337 and passing through revert #54580.
    const answeredShow = {
      ...defaults,
      ui: {
        ...defaults.ui,
        hideDefaultBranchWorkspace: false,
        defaultBranchHiddenNoticeSeen: true,
        _defaultBranchHiddenByDefaultMigrated: true
      }
    }
    const normalizedShow = normalizeLoadedUiState(
      answeredShow,
      defaults,
      defaults.onboarding,
      false,
      false,
      () => undefined
    )
    expect(normalizedShow.hideDefaultBranchWorkspace).toBe(false)
    expect(normalizedShow.defaultBranchHiddenNoticeSeen).toBe(true)
    expect(normalizedShow._defaultBranchHiddenByDefaultMigrated).toBe(true)

    // Exact on-disk shape left after turning hide off under #54337 (Filters toggle) and passing through revert #54580.
    const turnedOff = {
      ...defaults,
      ui: {
        ...defaults.ui,
        hideDefaultBranchWorkspace: false,
        defaultBranchHiddenNoticeSeen: false,
        _defaultBranchHiddenByDefaultMigrated: true
      }
    }
    const normalizedOff = normalizeLoadedUiState(
      turnedOff,
      defaults,
      defaults.onboarding,
      false,
      false,
      () => undefined
    )
    expect(normalizedOff.hideDefaultBranchWorkspace).toBe(false)
    expect(normalizedOff._defaultBranchHiddenByDefaultMigrated).toBe(true)
  })
})
