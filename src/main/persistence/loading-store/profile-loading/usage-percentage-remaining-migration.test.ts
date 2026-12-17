import { describe, expect, it, vi } from 'vitest'
import { getDefaultPersistedState } from '../../../../shared/orca-profiles/constants'
import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import { normalizeLoadedUiState } from './normalize-loaded-ui-state'

function loadUi(uiOverrides: Partial<PersistedState['ui']>) {
  const defaults = getDefaultPersistedState('/tmp/home')
  const parsed: PersistedState = {
    ...defaults,
    ui: {
      ...defaults.ui,
      ...uiOverrides
    }
  }
  const markNeedsSave = vi.fn()
  const ui = normalizeLoadedUiState(
    parsed,
    defaults,
    defaults.onboarding,
    false,
    false,
    markNeedsSave
  )
  return { ui, markNeedsSave }
}

describe('usagePercentageDisplay one-shot remaining migration', () => {
  it('migrates legacy profiles stuck on used to remaining once and stamps the migration marker', () => {
    const { ui, markNeedsSave } = loadUi({
      usagePercentageDisplay: 'used',
      _usagePaceRemainingDefaultMigrated: undefined
    })

    expect(ui.usagePercentageDisplay).toBe('remaining')
    expect(ui._usagePaceRemainingDefaultMigrated).toBe(true)
    expect(markNeedsSave).toHaveBeenCalled()
  })

  it('preserves an explicit used choice after the one-shot migration has already run', () => {
    const { ui } = loadUi({
      usagePercentageDisplay: 'used',
      _usagePaceRemainingDefaultMigrated: true
    })

    expect(ui.usagePercentageDisplay).toBe('used')
    expect(ui._usagePaceRemainingDefaultMigrated).toBe(true)
  })
})
