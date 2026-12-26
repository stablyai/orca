import {
  teamDisablesUpdatesFor,
  teamRequiresMinimumUpdateFor,
  type OrcaCloudTeamPolicy
} from '../../../../../shared/orca-profiles/orca-cloud-team-policy'
import type { AutomaticUpdateMode } from '../../../../../shared/updater/automatic-update-mode'

export type AutomaticUpdatesSettingState = {
  teamDisabled: boolean
  teamForced: boolean
  teamMinimumRequired: boolean
  effectiveMode: AutomaticUpdateMode
}

export function resolveAutomaticUpdatesSettingState(
  mode: AutomaticUpdateMode,
  teamPolicy:
    | Pick<OrcaCloudTeamPolicy, 'disableUpdates' | 'forceUpdates' | 'minimumVersion'>
    | undefined,
  appVersion: string | null
): AutomaticUpdatesSettingState {
  const teamDisabled = teamDisablesUpdatesFor(teamPolicy, appVersion)
  const teamForced = !teamDisabled && teamPolicy?.forceUpdates === true
  const teamMinimumRequired = !teamDisabled && teamRequiresMinimumUpdateFor(teamPolicy, appVersion)
  const effectiveMode: AutomaticUpdateMode = mode === 'off' && teamMinimumRequired ? 'notify' : mode
  return { teamDisabled, teamForced, teamMinimumRequired, effectiveMode }
}
