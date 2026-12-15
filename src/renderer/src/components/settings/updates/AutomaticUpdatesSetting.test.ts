import { describe, expect, it } from 'vitest'
import { resolveAutomaticUpdatesSettingState } from './automatic-updates-setting-state'

describe('resolveAutomaticUpdatesSettingState', () => {
  it('promotes local off to notify when below minimumVersion even if disableUpdates is set', () => {
    const state = resolveAutomaticUpdatesSettingState(
      'off',
      { disableUpdates: true, minimumVersion: '2.0.0' },
      '1.4.286'
    )
    expect(state).toEqual({
      teamDisabled: false,
      teamForced: false,
      teamMinimumRequired: true,
      effectiveMode: 'notify'
    })
  })

  it('shows teamDisabled once the client meets minimumVersion with disableUpdates', () => {
    const state = resolveAutomaticUpdatesSettingState(
      'off',
      { disableUpdates: true, minimumVersion: '2.0.0' },
      '2.0.0'
    )
    expect(state).toEqual({
      teamDisabled: true,
      teamForced: false,
      teamMinimumRequired: false,
      effectiveMode: 'off'
    })
  })

  it('preserves auto mode when below minimumVersion without forceUpdates', () => {
    const state = resolveAutomaticUpdatesSettingState(
      'auto',
      { minimumVersion: '2.0.0' },
      '1.4.286'
    )
    expect(state).toEqual({
      teamDisabled: false,
      teamForced: false,
      teamMinimumRequired: true,
      effectiveMode: 'auto'
    })
  })

  it('marks teamForced when forceUpdates is enabled and not disabled', () => {
    const state = resolveAutomaticUpdatesSettingState(
      'off',
      { forceUpdates: true, minimumVersion: '2.0.0' },
      '1.4.286'
    )
    expect(state).toEqual({
      teamDisabled: false,
      teamForced: true,
      teamMinimumRequired: true,
      effectiveMode: 'notify'
    })
  })
})
