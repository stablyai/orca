import { expect, it } from 'vitest'
import { updaterFailureText } from '../../../shared/updater/updater-failure-copy'
import {
  applyEmergencyUpdateFloor,
  isTeamUpdatesDisabled,
  managesUpdates,
  mergeMachineUpdatePolicy,
  releaseSelectionPolicy,
  requiredMinimumVersion,
  requiresTeamRelease,
  teamAllowsUpdate,
  updatePolicyFailureCode,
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

it('merges machine update policy with team policy using strictest-wins per key', () => {
  const team = {
    orgIds: ['org_a'],
    updateChannel: 'rc',
    minimumVersion: '2.0.0',
    updateDelayDays: 3,
    forceUpdates: true,
    forceUpdateDelayDays: 2,
    forceUsesMemberDelay: true
  } as const
  expect(mergeMachineUpdatePolicy(team, undefined)).toBe(team)
  expect(mergeMachineUpdatePolicy(team, {})).toBe(team)
  expect(mergeMachineUpdatePolicy(undefined, undefined)).toBeUndefined()

  // Machine stricter on every key; team orgIds preserved and force delay cannot undercut machine delay.
  const machineStricter = mergeMachineUpdatePolicy(team, {
    updateChannel: 'stable',
    minimumVersion: '2.2.0',
    updateDelayDays: 14
  })
  expect(machineStricter).toEqual({
    orgIds: ['org_a'],
    managedByMachine: true,
    updateChannel: 'stable',
    minimumVersion: '2.2.0',
    updateDelayDays: 14,
    forceUpdates: true,
    forceUpdateDelayDays: 2,
    forceUsesMemberDelay: true,
    machineDelayFloorDays: 14
  })
  expect(
    releaseSelectionPolicy({
      team: machineStricter,
      variant: 'default',
      version: '2.0.0',
      includePrerelease: true,
      ignoreDelay: true,
      getUpdateDelayDays: () => 0
    })
  ).toEqual({
    isPerfCheck: false,
    includePrerelease: false,
    delayDays: 14,
    minimumVersion: '2.2.0'
  })

  // Team stricter on every key.
  expect(
    mergeMachineUpdatePolicy(
      { orgIds: ['org_a'], updateChannel: 'stable', minimumVersion: '2.5.0', updateDelayDays: 21 },
      { updateChannel: 'rc', minimumVersion: '2.1.0', updateDelayDays: 7 }
    )
  ).toEqual({
    orgIds: ['org_a'],
    managedByMachine: true,
    updateChannel: 'stable',
    minimumVersion: '2.5.0',
    updateDelayDays: 21
  })

  // Machine-only policy governs updates even when signed out (empty orgIds).
  const machineOnly = mergeMachineUpdatePolicy(undefined, {
    updateChannel: 'stable',
    updateDelayDays: 7
  })
  expect(machineOnly).toEqual({
    orgIds: [],
    managedByMachine: true,
    updateChannel: 'stable',
    updateDelayDays: 7
  })
  expect(managesUpdates(machineOnly)).toBe(true)

  // Refusal copy follows the policy source: team-only keeps "team"; machine alone or with team uses "organization".
  expect(updaterFailureText(updatePolicyFailureCode(team))).toBe('Your team manages Orca updates.')
  expect(updaterFailureText(updatePolicyFailureCode(machineOnly))).toBe(
    'Your organization manages Orca updates.'
  )
  expect(updaterFailureText(updatePolicyFailureCode(machineStricter))).toBe(
    'Your organization manages Orca updates.'
  )

  // Machine disableUpdates blocks the Orca emergency floor and team minimumVersion.
  const emergency = applyEmergencyUpdateFloor({ orgIds: ['org_a'] }, '2.0.0', '1.9.0')
  const machineOffOverEmergency = mergeMachineUpdatePolicy(emergency, { disableUpdates: true })
  expect(machineOffOverEmergency?.emergency).toBeUndefined()
  expect(machineOffOverEmergency?.minimumVersion).toBeUndefined()
  expect(isTeamUpdatesDisabled(machineOffOverEmergency, '1.9.0')).toBe(true)
  expect(requiresTeamRelease(machineOffOverEmergency, '1.9.0', '2.0.0')).toBe(false)
  expect(
    teamAllowsUpdate(
      machineOffOverEmergency,
      { policy: machineOffOverEmergency, tags: ['v2.0.0'] },
      '1.9.0',
      '2.0.0',
      true
    )
  ).toBe(false)

  // Machine policy without disableUpdates preserves the emergency floor while still enforcing stricter keys.
  const machineChannelOverEmergency = mergeMachineUpdatePolicy(
    applyEmergencyUpdateFloor({ orgIds: ['org_a'] }, '2.0.0-rc.1', '1.9.0'),
    { updateChannel: 'stable', minimumVersion: '2.1.0' }
  )
  expect(machineChannelOverEmergency).toEqual({
    orgIds: ['org_a'],
    managedByMachine: true,
    updateChannel: 'stable',
    updateDelayDays: 0,
    minimumVersion: '2.1.0',
    emergency: true
  })

  // Machine disableUpdates + machine minimumVersion never weakens a higher team minimumVersion,
  // while still blocking an Orca emergency floor above the machine minimum.
  expect(
    mergeMachineUpdatePolicy(
      { orgIds: ['org_a'], minimumVersion: '3.0.0' },
      { disableUpdates: true, minimumVersion: '2.0.0' }
    )
  ).toEqual({
    orgIds: ['org_a'],
    managedByMachine: true,
    disableUpdates: true,
    minimumVersion: '3.0.0'
  })
  expect(
    mergeMachineUpdatePolicy(applyEmergencyUpdateFloor({ orgIds: ['org_a'] }, '3.0.0', '1.0.0'), {
      disableUpdates: true,
      minimumVersion: '2.0.0'
    })
  ).toEqual({
    orgIds: ['org_a'],
    managedByMachine: true,
    updateChannel: 'stable',
    updateDelayDays: 0,
    disableUpdates: true,
    minimumVersion: '2.0.0'
  })

  // Machine updateDelayDays acts as a floor under team forceUpdates + forceUsesMemberDelay:
  // a larger member delay is preserved, a smaller member delay rises to the machine floor, and 0 is a no-op.
  const forceWithMachineDelay = mergeMachineUpdatePolicy(
    { orgIds: ['org_a'], forceUpdates: true, forceUsesMemberDelay: true },
    { updateDelayDays: 7 }
  )
  expect(
    releaseSelectionPolicy({
      team: forceWithMachineDelay,
      variant: 'default',
      version: '2.0.0',
      includePrerelease: false,
      ignoreDelay: false,
      getUpdateDelayDays: () => 14
    }).delayDays
  ).toBe(14)
  expect(
    releaseSelectionPolicy({
      team: forceWithMachineDelay,
      variant: 'default',
      version: '2.0.0',
      includePrerelease: false,
      ignoreDelay: false,
      getUpdateDelayDays: () => 2
    }).delayDays
  ).toBe(7)
  const forceWithZeroMachineDelay = mergeMachineUpdatePolicy(
    { orgIds: ['org_a'], forceUpdates: true, forceUsesMemberDelay: true },
    { updateDelayDays: 0 }
  )
  expect(
    releaseSelectionPolicy({
      team: forceWithZeroMachineDelay,
      variant: 'default',
      version: '2.0.0',
      includePrerelease: false,
      ignoreDelay: false,
      getUpdateDelayDays: () => 14
    }).delayDays
  ).toBe(14)
  expect(
    releaseSelectionPolicy({
      team: mergeMachineUpdatePolicy(undefined, { updateDelayDays: 90 }),
      variant: 'default',
      version: '2.0.0',
      includePrerelease: false,
      ignoreDelay: true,
      getUpdateDelayDays: () => 0
    }).delayDays
  ).toBe(30)

  // Both team and machine policy delays cap at 30 days, preserving strictest-wins under the cap.
  expect(
    releaseSelectionPolicy({
      team: { orgIds: ['org_a'], updateDelayDays: 60 },
      variant: 'default',
      version: '2.0.0',
      includePrerelease: false,
      ignoreDelay: true,
      getUpdateDelayDays: () => 0
    }).delayDays
  ).toBe(30)
  expect(
    releaseSelectionPolicy({
      team: mergeMachineUpdatePolicy(
        { orgIds: ['org_a'], updateDelayDays: 7 },
        { updateDelayDays: 60 }
      ),
      variant: 'default',
      version: '2.0.0',
      includePrerelease: false,
      ignoreDelay: true,
      getUpdateDelayDays: () => 0
    }).delayDays
  ).toBe(30)
  expect(
    releaseSelectionPolicy({
      team: mergeMachineUpdatePolicy(
        { orgIds: ['org_a'], forceUpdates: true, forceUpdateDelayDays: 2 },
        { updateDelayDays: 60 }
      ),
      variant: 'default',
      version: '2.0.0',
      includePrerelease: false,
      ignoreDelay: true,
      getUpdateDelayDays: () => 0
    }).delayDays
  ).toBe(30)
})
