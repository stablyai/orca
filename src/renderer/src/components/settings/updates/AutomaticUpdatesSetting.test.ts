import { describe, expect, it } from 'vitest'
import {
  resolveAutomaticUpdatesSettingState,
  resolveEffectiveUpdatePolicyLocks
} from './automatic-updates-setting-state'

describe('resolveAutomaticUpdatesSettingState', () => {
  it('promotes local off to notify when below minimumVersion even if disableUpdates is set', () => {
    const state = resolveAutomaticUpdatesSettingState(
      'off',
      { disableUpdates: true, minimumVersion: '2.0.0' },
      '1.4.286'
    )
    expect(state).toEqual({
      teamDisabled: false,
      disabledBy: null,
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
      disabledBy: 'team',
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
      disabledBy: null,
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
      disabledBy: null,
      teamForced: true,
      teamMinimumRequired: true,
      effectiveMode: 'notify'
    })
  })

  it('maps machine-policy off, delay, and minimum locks alongside team policy', () => {
    // Machine off disables updates under organization label even when signed out or team sets a minimum.
    expect(
      resolveAutomaticUpdatesSettingState('auto', undefined, '1.4.286', { disableUpdates: true })
    ).toEqual({
      teamDisabled: true,
      disabledBy: 'organization',
      teamForced: false,
      teamMinimumRequired: false,
      effectiveMode: 'auto'
    })
    expect(
      resolveEffectiveUpdatePolicyLocks(
        { minimumVersion: '2.0.0', forceUpdates: true },
        { disableUpdates: true },
        '1.4.286'
      )
    ).toEqual({
      disabledBy: 'organization',
      teamForced: false,
      minimumRequired: false,
      delayLock: null,
      channelLock: { channel: null, source: 'organization' }
    })

    // Machine minimum above installed version disables Off (promotes to notify) without locking the row.
    expect(
      resolveAutomaticUpdatesSettingState('off', undefined, '1.4.286', { minimumVersion: '2.0.0' })
    ).toEqual({
      teamDisabled: false,
      disabledBy: null,
      teamForced: false,
      teamMinimumRequired: true,
      effectiveMode: 'notify'
    })

    // When both machine and team disable updates, organization attribution wins (consistent with delay ties).
    expect(
      resolveEffectiveUpdatePolicyLocks(
        { disableUpdates: true },
        { disableUpdates: true },
        '1.4.286'
      ).disabledBy
    ).toBe('organization')

    // Effective delay lock attributes to organization when machine delay wins or ties, and to team when team delay is stricter.
    expect(
      resolveEffectiveUpdatePolicyLocks(undefined, { updateDelayDays: 14 }, '1.4.286').delayLock
    ).toEqual({ days: 14, source: 'organization' })
    expect(
      resolveEffectiveUpdatePolicyLocks({ updateDelayDays: 7 }, { updateDelayDays: 14 }, '1.4.286')
        .delayLock
    ).toEqual({ days: 14, source: 'organization' })
    expect(
      resolveEffectiveUpdatePolicyLocks({ updateDelayDays: 21 }, { updateDelayDays: 7 }, '1.4.286')
        .delayLock
    ).toEqual({ days: 21, source: 'team' })
  })

  it('locks the advanced channel picker whenever team or machine policy manages updates', () => {
    expect(
      resolveEffectiveUpdatePolicyLocks(undefined, undefined, '1.4.286').channelLock
    ).toBeNull()
    expect(
      resolveEffectiveUpdatePolicyLocks(undefined, { updateChannel: 'stable' }, '1.4.286')
        .channelLock
    ).toEqual({ channel: 'stable', source: 'organization' })
    expect(
      resolveEffectiveUpdatePolicyLocks(undefined, { updateDelayDays: 14 }, '1.4.286').channelLock
    ).toEqual({ channel: null, source: 'organization' })
    expect(
      resolveEffectiveUpdatePolicyLocks({ updateChannel: 'rc' }, undefined, '1.4.286').channelLock
    ).toEqual({ channel: 'rc', source: 'team' })
    expect(
      resolveEffectiveUpdatePolicyLocks({ updateDelayDays: 7 }, undefined, '1.4.286').channelLock
    ).toEqual({ channel: null, source: 'team' })
    expect(
      resolveEffectiveUpdatePolicyLocks(
        { updateChannel: 'stable' },
        { updateChannel: 'rc' },
        '1.4.286'
      ).channelLock
    ).toEqual({ channel: 'stable', source: 'team' })
    expect(
      resolveEffectiveUpdatePolicyLocks(
        { updateChannel: 'rc' },
        { updateChannel: 'stable' },
        '1.4.286'
      ).channelLock
    ).toEqual({ channel: 'stable', source: 'organization' })
  })
})
