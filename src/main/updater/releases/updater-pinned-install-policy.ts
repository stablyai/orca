import { isPerfPrereleaseAppVersion } from '../../../shared/app-lifecycle/identity/app-version'
import { getVersionChannel, hasDedicatedReleaseRepo } from '../../../shared/updater/release-channel'
import { compareVersions, isValidVersion } from './updater-fallback'
import {
  applyEmergencyUpdateFloor,
  isTeamUpdatesDisabled,
  managesUpdates,
  requiredMinimumVersion,
  type TeamUpdatePolicy
} from './updater-release-policy'

/** Stateless version check for pinned remote updates: enforces disableUpdates and version constraints. */
export function validatePinnedInstallPolicy(
  currentVersion: string,
  expectedVersion: string | undefined,
  policyContext: { teamPolicy?: TeamUpdatePolicy; emergencyFloor: string | null }
): 'allow' | 'disabled' | 'policy-blocked' {
  const effectiveTeam = applyEmergencyUpdateFloor(
    policyContext.teamPolicy,
    policyContext.emergencyFloor,
    currentVersion
  )
  if (isTeamUpdatesDisabled(effectiveTeam, currentVersion)) {
    return 'disabled'
  }
  if (!managesUpdates(effectiveTeam)) {
    return 'allow'
  }
  const expected = expectedVersion?.trim()
  if (!expected || !isValidVersion(expected)) {
    return 'policy-blocked'
  }
  if (isValidVersion(currentVersion) && compareVersions(expected, currentVersion) <= 0) {
    return 'policy-blocked'
  }
  const channel = getVersionChannel(expected)
  if (
    !channel ||
    hasDedicatedReleaseRepo(channel) ||
    isPerfPrereleaseAppVersion(expected) ||
    (effectiveTeam?.updateChannel === 'stable' && channel !== 'stable')
  ) {
    return 'policy-blocked'
  }
  const minimum = requiredMinimumVersion(effectiveTeam, currentVersion)
  return minimum && compareVersions(expected, minimum) < 0 ? 'policy-blocked' : 'allow'
}
