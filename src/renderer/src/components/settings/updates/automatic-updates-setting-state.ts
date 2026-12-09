import { compareAppVersions } from '../../../../../shared/app-lifecycle/identity/app-version'
import {
  teamRequiresMinimumUpdateFor,
  type OrcaCloudTeamPolicy
} from '../../../../../shared/orca-profiles/orca-cloud-team-policy'
import type {
  ManagedUpdateChannel,
  ManagedUpdatePolicy
} from '../../../../../shared/orca-profiles/orca-managed-policy'
import type { AutomaticUpdateMode } from '../../../../../shared/updater/automatic-update-mode'
import { normalizeUpdateDelayDays } from '../../../../../shared/updater/update-delay'

export type UpdatePolicyLockSource = 'team' | 'organization'

export type EffectiveUpdatePolicyLocks = {
  disabledBy: UpdatePolicyLockSource | null
  teamForced: boolean
  minimumRequired: boolean
  delayLock: { days: number; source: UpdatePolicyLockSource } | null
  channelLock: { channel: ManagedUpdateChannel | null; source: UpdatePolicyLockSource } | null
}

export type AutomaticUpdatesSettingState = {
  teamDisabled: boolean
  disabledBy: UpdatePolicyLockSource | null
  teamForced: boolean
  teamMinimumRequired: boolean
  effectiveMode: AutomaticUpdateMode
}

export function resolveEffectiveUpdatePolicyLocks(
  teamPolicy:
    | Pick<
        OrcaCloudTeamPolicy,
        'disableUpdates' | 'forceUpdates' | 'minimumVersion' | 'updateChannel' | 'updateDelayDays'
      >
    | undefined,
  machinePolicy: ManagedUpdatePolicy | undefined,
  appVersion: string | null
): EffectiveUpdatePolicyLocks {
  const machineDisables = machinePolicy?.disableUpdates === true
  // Mirror mergeMachineUpdatePolicy: machine disable without its own minimum blocks team minimums;
  // when machine sets its own minimum, keep the stricter of team and machine minimums.
  const teamMinimum =
    machineDisables && !machinePolicy?.minimumVersion ? undefined : teamPolicy?.minimumVersion
  const effectiveMinimum =
    teamMinimum && machinePolicy?.minimumVersion
      ? compareAppVersions(machinePolicy.minimumVersion, teamMinimum) > 0
        ? machinePolicy.minimumVersion
        : teamMinimum
      : (teamMinimum ?? machinePolicy?.minimumVersion)
  const minimumRequired = teamRequiresMinimumUpdateFor(
    effectiveMinimum ? { minimumVersion: effectiveMinimum } : undefined,
    appVersion
  )
  const disabled = (teamPolicy?.disableUpdates === true || machineDisables) && !minimumRequired
  const disabledBy: UpdatePolicyLockSource | null = !disabled
    ? null
    : machineDisables
      ? 'organization'
      : 'team'
  const teamForced = !disabled && teamPolicy?.forceUpdates === true

  const teamDelay =
    teamPolicy?.updateDelayDays !== undefined
      ? normalizeUpdateDelayDays(teamPolicy.updateDelayDays)
      : undefined
  const machineDelay =
    machinePolicy?.updateDelayDays !== undefined
      ? normalizeUpdateDelayDays(machinePolicy.updateDelayDays)
      : undefined
  const delayLock: EffectiveUpdatePolicyLocks['delayLock'] =
    teamDelay === undefined && machineDelay === undefined
      ? null
      : machineDelay !== undefined && (teamDelay === undefined || machineDelay >= teamDelay)
        ? { days: machineDelay, source: 'organization' }
        : { days: teamDelay!, source: 'team' }

  const machineManages =
    machinePolicy?.disableUpdates === true ||
    machinePolicy?.updateChannel !== undefined ||
    machinePolicy?.minimumVersion !== undefined ||
    machinePolicy?.updateDelayDays !== undefined
  const teamManages =
    teamPolicy?.disableUpdates === true ||
    teamPolicy?.forceUpdates === true ||
    teamPolicy?.updateChannel !== undefined ||
    teamPolicy?.minimumVersion !== undefined ||
    teamPolicy?.updateDelayDays !== undefined
  const effectiveChannel: ManagedUpdateChannel | null =
    teamPolicy?.updateChannel === 'stable' || machinePolicy?.updateChannel === 'stable'
      ? 'stable'
      : (teamPolicy?.updateChannel ?? machinePolicy?.updateChannel ?? null)
  const channelLock: EffectiveUpdatePolicyLocks['channelLock'] =
    !machineManages && !teamManages
      ? null
      : effectiveChannel !== null
        ? {
            channel: effectiveChannel,
            source: machinePolicy?.updateChannel === effectiveChannel ? 'organization' : 'team'
          }
        : {
            channel: null,
            source: machineManages ? 'organization' : 'team'
          }

  return { disabledBy, teamForced, minimumRequired, delayLock, channelLock }
}

export function resolveAutomaticUpdatesSettingState(
  mode: AutomaticUpdateMode,
  teamPolicy:
    | Pick<OrcaCloudTeamPolicy, 'disableUpdates' | 'forceUpdates' | 'minimumVersion'>
    | undefined,
  appVersion: string | null,
  machinePolicy?: ManagedUpdatePolicy
): AutomaticUpdatesSettingState {
  const { disabledBy, teamForced, minimumRequired } = resolveEffectiveUpdatePolicyLocks(
    teamPolicy,
    machinePolicy,
    appVersion
  )
  const teamDisabled = disabledBy !== null
  const effectiveMode: AutomaticUpdateMode = mode === 'off' && minimumRequired ? 'notify' : mode
  return {
    teamDisabled,
    disabledBy,
    teamForced,
    teamMinimumRequired: minimumRequired,
    effectiveMode
  }
}
