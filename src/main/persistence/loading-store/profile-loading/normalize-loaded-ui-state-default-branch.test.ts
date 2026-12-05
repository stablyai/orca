import { describe, expect, it } from 'vitest'
import { normalizeLoadedUiState } from './normalize-loaded-ui-state'
import { LoadedCohortMigrationOperations } from './loaded-cohort-migrations'
import { newProfileSeededState } from './new-profile-cohort-seeds'
import { getDefaultPersistedState } from '../../../../shared/orca-profiles/constants'
import { resolveHideDefaultBranchWorkspace } from '../../../../shared/workspace-view/default-branch-visibility'

describe('default-branch visibility persistence (R2, R5, R6)', () => {
  it('gives a newly created profile default-on via the new key while keeping legacy hideDefaultBranchWorkspace=false (R5, R6)', () => {
    const runtime = { loadNeedsSave: false }
    const cohorts = new LoadedCohortMigrationOperations(runtime)
    const fresh = cohorts.migrateCohortSeeds(getDefaultPersistedState('/tmp'), false)

    // New profile gets default-on via defaultBranchHidden.
    expect(fresh.ui.defaultBranchHidden).toBe(true)
    expect(fresh.ui.defaultBranchHiddenNoticeSeen).toBe(false)
    expect(resolveHideDefaultBranchWorkspace(fresh.ui)).toBe(true)
    // Pre-PR rollback safety (R6): legacy key stays false so pre-PR builds show no hide it did not choose.
    expect(fresh.ui.hideDefaultBranchWorkspace).toBe(false)

    const seeded = newProfileSeededState()
    expect(seeded.ui.defaultBranchHidden).toBe(true)
    expect(seeded.ui.hideDefaultBranchWorkspace).toBe(false)
  })

  it('keeps an existing profile with hideDefaultBranchWorkspace=false off and skips default-on migration (R2, R5)', () => {
    const defaults = getDefaultPersistedState('/tmp')
    const runtime = { loadNeedsSave: false }
    const cohorts = new LoadedCohortMigrationOperations(runtime)

    const existingOff = cohorts.migrateCohortSeeds(
      {
        ...defaults,
        ui: {
          ...defaults.ui,
          hideDefaultBranchWorkspace: false
        }
      },
      true
    )
    const normalizedOff = normalizeLoadedUiState(
      existingOff,
      defaults,
      defaults.onboarding,
      false,
      false,
      () => undefined
    )
    expect(normalizedOff.defaultBranchHidden).toBeUndefined()
    expect(normalizedOff.hideDefaultBranchWorkspace).toBe(false)
    expect(resolveHideDefaultBranchWorkspace(normalizedOff)).toBe(false)

    // Exact on-disk shape left after answering Show under #54337 and passing through revert #54580.
    const answeredShow = cohorts.migrateCohortSeeds(
      {
        ...defaults,
        ui: {
          ...defaults.ui,
          hideDefaultBranchWorkspace: false,
          defaultBranchHiddenNoticeSeen: true,
          _defaultBranchHiddenByDefaultMigrated: true
        }
      },
      true
    )
    const normalizedShow = normalizeLoadedUiState(
      answeredShow,
      defaults,
      defaults.onboarding,
      false,
      false,
      () => undefined
    )
    expect(normalizedShow.hideDefaultBranchWorkspace).toBe(false)
    expect(resolveHideDefaultBranchWorkspace(normalizedShow)).toBe(false)
  })

  it('keeps an existing profile with hideDefaultBranchWorkspace=true on and respects user-set defaultBranchHidden (R5, R6)', () => {
    const defaults = getDefaultPersistedState('/tmp')
    const runtime = { loadNeedsSave: false }
    const cohorts = new LoadedCohortMigrationOperations(runtime)

    const existingOn = cohorts.migrateCohortSeeds(
      {
        ...defaults,
        ui: {
          ...defaults.ui,
          hideDefaultBranchWorkspace: true
        }
      },
      true
    )
    const normalizedOn = normalizeLoadedUiState(
      existingOn,
      defaults,
      defaults.onboarding,
      false,
      false,
      () => undefined
    )
    expect(normalizedOn.hideDefaultBranchWorkspace).toBe(true)
    expect(resolveHideDefaultBranchWorkspace(normalizedOn)).toBe(true)

    // New key set by user is respected in both directions.
    expect(
      resolveHideDefaultBranchWorkspace({
        hideDefaultBranchWorkspace: false,
        defaultBranchHidden: true
      })
    ).toBe(true)
    expect(
      resolveHideDefaultBranchWorkspace({
        hideDefaultBranchWorkspace: true,
        defaultBranchHidden: false
      })
    ).toBe(false)
  })
})
