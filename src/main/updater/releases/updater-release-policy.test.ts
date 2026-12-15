import { expect, it } from 'vitest'
import {
  applyEmergencyUpdateFloor,
  isTeamUpdatesDisabled,
  managesUpdates,
  releaseSelectionPolicy,
  requiredMinimumVersion,
  requiresTeamRelease,
  teamAllowsUpdate,
  type TeamUpdateApproval
} from './updater-release-policy'

it('applies the same prerelease precedence to required releases and the installed version', () => {
  const policy = { orgIds: ['org_a'], minimumVersion: '2.1.0-rc.a.9' }
  const current = '2.1.0-rc.A.10'
  expect(requiredMinimumVersion(policy, current)).toBe(policy.minimumVersion)
  expect(requiresTeamRelease(policy, current, policy.minimumVersion)).toBe(true)
})

it('requires a release offer to match the team, channel, and delay applied at installation', () => {
  const policy = { orgIds: ['org_a', 'org_b'], updateChannel: 'rc', updateDelayDays: 7 } as const
  const approval: TeamUpdateApproval = { policy, tags: ['v2.0.0-rc.1', 'v1.9.8'] }
  const current = '1.9.0'
  expect(
    teamAllowsUpdate(
      { ...policy, orgIds: ['org_a', 'org_b'] },
      approval,
      current,
      '2.0.0-rc.1',
      true
    )
  ).toBe(true)
  expect(teamAllowsUpdate(policy, approval, current, '1.9.8', true)).toBe(true)
  expect(teamAllowsUpdate(policy, approval, current, '2.0.0-rc.1', false)).toBe(false)
  expect(teamAllowsUpdate(policy, approval, current, '2.0.0', true)).toBe(false)
  expect(teamAllowsUpdate({ ...policy, orgIds: ['org_b'] }, approval, current, '1.9.8', true)).toBe(
    false
  )
  expect(
    teamAllowsUpdate({ ...policy, updateChannel: 'stable' }, approval, current, '2.0.0-rc.1', true)
  ).toBe(false)
  expect(
    teamAllowsUpdate({ ...policy, updateDelayDays: 14 }, approval, current, '1.9.8', true)
  ).toBe(false)
  expect(teamAllowsUpdate(policy, null, current, '1.9.8', true)).toBe(false)
  expect(teamAllowsUpdate(undefined, null, current, '2.0.0-rc.1', false)).toBe(true)
})

it('uses the forcing team delay and revokes a cached offer when the required minimum changes', () => {
  const policy = {
    orgIds: ['org_a', 'org_b'],
    updateChannel: 'stable',
    updateDelayDays: 30,
    forceUpdates: true,
    forceUpdateDelayDays: 7,
    minimumVersion: '2.1.0'
  } as const
  expect(
    releaseSelectionPolicy({
      team: policy,
      variant: 'default',
      version: '2.0.0',
      includePrerelease: true,
      ignoreDelay: true,
      getUpdateDelayDays: () => 0
    })
  ).toEqual({ isPerfCheck: false, includePrerelease: false, delayDays: 7, minimumVersion: '2.1.0' })
  const approval = { policy, tags: ['v2.1.0'] }
  expect(teamAllowsUpdate(policy, approval, '2.0.0', '2.1.0', true)).toBe(true)
  expect(
    teamAllowsUpdate({ ...policy, minimumVersion: '2.1.1' }, approval, '2.0.0', '2.1.0', true)
  ).toBe(false)
})

it('uses the persisted RC preference for an unpinned required update from a stable release', () => {
  const team = { orgIds: ['org_a'], minimumVersion: '2.1.0-rc.1' }
  const check = {
    variant: 'default',
    version: '2.0.0',
    includePrerelease: false,
    memberChannel: 'rc',
    ignoreDelay: false,
    getUpdateDelayDays: null
  } as const
  expect(releaseSelectionPolicy({ ...check, team }).includePrerelease).toBe(true)
  expect(
    releaseSelectionPolicy({ ...check, team: { orgIds: team.orgIds, forceUpdates: true } })
      .includePrerelease
  ).toBe(true)
  expect(
    releaseSelectionPolicy({ ...check, team: { ...team, updateChannel: 'stable' } })
      .includePrerelease
  ).toBe(false)
  expect(releaseSelectionPolicy({ ...check, team: undefined }).includePrerelease).toBe(false)
})

it('enforces the emergency floor through verified release selection only while governed and below it', () => {
  const team = {
    orgIds: ['org_a'],
    updateChannel: 'rc',
    updateDelayDays: 30,
    minimumVersion: '3.0.0',
    forceUpdates: true,
    forceUpdateDelayDays: 21
  } as const
  const floor = '2.0.0'
  const current = '1.9.0'
  const original = { policy: team, tags: ['v1.9.1-rc.1'] }
  const emergency = applyEmergencyUpdateFloor(team, floor, current)
  expect(applyEmergencyUpdateFloor(undefined, floor, current)).toBeUndefined()
  expect(applyEmergencyUpdateFloor(team, floor, floor)).toBe(team)
  expect(
    releaseSelectionPolicy({
      team: emergency,
      variant: 'perf',
      version: current,
      includePrerelease: true,
      ignoreDelay: false,
      getUpdateDelayDays: () => 30
    })
  ).toEqual({ isPerfCheck: false, includePrerelease: false, delayDays: 0, minimumVersion: floor })
  expect(requiresTeamRelease(emergency, current, '1.9.1')).toBe(false)
  expect(requiresTeamRelease(emergency, current, floor)).toBe(true)
  expect(teamAllowsUpdate(emergency, original, current, '1.9.1-rc.1', true)).toBe(false)
  expect(
    teamAllowsUpdate(emergency, { policy: emergency, tags: ['v2.0.0'] }, current, floor, true)
  ).toBe(true)
  expect(
    teamAllowsUpdate(team, { policy: emergency, tags: ['v2.0.0'] }, current, floor, true)
  ).toBe(false)
})

it('blocks updates when team policy sets disableUpdates unless an emergency floor applies', () => {
  const disabled = { orgIds: ['org_a'], disableUpdates: true } as const
  expect(managesUpdates(disabled)).toBe(true)
  expect(isTeamUpdatesDisabled(disabled, '1.9.0')).toBe(true)
  expect(
    teamAllowsUpdate(disabled, { policy: disabled, tags: ['v2.0.0'] }, '1.9.0', '2.0.0', true)
  ).toBe(false)
  expect(requiresTeamRelease(disabled, '1.9.0', '2.0.0')).toBe(false)

  const emergency = applyEmergencyUpdateFloor(disabled, '2.0.0', '1.9.0')
  expect(isTeamUpdatesDisabled(emergency, '1.9.0')).toBe(false)
  expect(
    teamAllowsUpdate(emergency, { policy: emergency, tags: ['v2.0.0'] }, '1.9.0', '2.0.0', true)
  ).toBe(true)
})

it('lets a required minimumVersion update through disableUpdates and keeps lesser releases blocked', () => {
  const policy = { orgIds: ['org_a'], disableUpdates: true, minimumVersion: '2.0.0' } as const
  const approval = { policy, tags: ['v2.0.0', 'v1.9.5'] }
  expect(isTeamUpdatesDisabled(policy, '1.9.0')).toBe(false)
  expect(requiresTeamRelease(policy, '1.9.0', '2.0.0')).toBe(true)
  expect(teamAllowsUpdate(policy, approval, '1.9.0', '2.0.0', true)).toBe(true)
  // A release below the required minimum stays vetoed.
  expect(teamAllowsUpdate(policy, approval, '1.9.0', '1.9.5', true)).toBe(false)
  // At or above the minimum the veto applies in full again.
  expect(isTeamUpdatesDisabled(policy, '2.0.0')).toBe(true)
  expect(teamAllowsUpdate(policy, approval, '2.0.0', '2.1.0', true)).toBe(false)
  // The exemption does not bypass the pinned team approval.
  expect(teamAllowsUpdate(policy, null, '1.9.0', '2.0.0', true)).toBe(false)
  expect(teamAllowsUpdate(policy, approval, '1.9.0', '2.0.0', false)).toBe(false)
})
