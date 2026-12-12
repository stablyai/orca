import { isDeepStrictEqual } from 'node:util'
import { isPerfPrereleaseAppVersion } from '../../../shared/app-lifecycle/identity/app-version'
import type { OrcaCloudTeamPolicy } from '../../../shared/orca-profiles/orca-cloud-team-policy'
import type { UpdateCheckVariant } from '../lifecycle/updater-types'
import { compareVersions, isPrereleaseVersion, isValidVersion } from './updater-fallback'
import {
  getVersionChannel,
  hasDedicatedReleaseRepo,
  normalizeTagToVersion,
  type ReleaseChannel
} from '../../../shared/updater/release-channel'

export type TeamUpdatePolicy = Pick<
  OrcaCloudTeamPolicy,
  | 'updateChannel'
  | 'updateDelayDays'
  | 'minimumVersion'
  | 'disableUpdates'
  | 'forceUpdates'
  | 'forceUpdateDelayDays'
  | 'forceUsesMemberDelay'
  | 'restartDeadlineHours'
> & {
  orgIds: readonly string[]
  emergency?: true
}

export type TeamUpdateApproval = {
  policy: TeamUpdatePolicy | undefined
  tags: readonly string[]
}

export function isTeamUpdatesDisabled(
  policy: TeamUpdatePolicy | undefined,
  currentVersion?: string
): boolean {
  return (
    policy?.disableUpdates === true &&
    !policy.emergency &&
    !(currentVersion !== undefined && requiredMinimumVersion(policy, currentVersion) !== undefined)
  )
}

export function managesUpdates(policy: TeamUpdatePolicy | undefined): boolean {
  return (
    policy?.updateChannel !== undefined ||
    policy?.updateDelayDays !== undefined ||
    policy?.minimumVersion !== undefined ||
    policy?.disableUpdates === true ||
    policy?.forceUpdates === true
  )
}

export function sameTeamUpdatePolicy(
  left: TeamUpdatePolicy | undefined,
  right: TeamUpdatePolicy | undefined
): boolean {
  return (
    isDeepStrictEqual(left?.orgIds, right?.orgIds) &&
    left?.updateChannel === right?.updateChannel &&
    left?.updateDelayDays === right?.updateDelayDays &&
    left?.minimumVersion === right?.minimumVersion &&
    left?.disableUpdates === right?.disableUpdates &&
    left?.forceUpdates === right?.forceUpdates &&
    left?.forceUpdateDelayDays === right?.forceUpdateDelayDays &&
    left?.forceUsesMemberDelay === right?.forceUsesMemberDelay &&
    left?.restartDeadlineHours === right?.restartDeadlineHours &&
    left?.emergency === right?.emergency
  )
}

export function applyEmergencyUpdateFloor(
  team: TeamUpdatePolicy | undefined,
  minimum: string | null,
  currentVersion: string
): TeamUpdatePolicy | undefined {
  if (!team?.orgIds.length || !minimum || !isValidVersion(currentVersion)) {
    return team
  }
  const channel = getVersionChannel(minimum)
  if ((channel !== 'stable' && channel !== 'rc') || compareVersions(currentVersion, minimum) >= 0) {
    return team
  }
  return {
    orgIds: team.orgIds,
    updateChannel: channel,
    updateDelayDays: 0,
    minimumVersion: minimum,
    emergency: true
  }
}

export function requiredMinimumVersion(
  policy: TeamUpdatePolicy | undefined,
  currentVersion: string
): string | undefined {
  const minimum = policy?.minimumVersion
  return minimum && isValidVersion(currentVersion) && compareVersions(currentVersion, minimum) < 0
    ? minimum
    : undefined
}

export function requiresTeamRelease(
  policy: TeamUpdatePolicy | undefined,
  currentVersion: string,
  version: string
): boolean {
  if (isTeamUpdatesDisabled(policy, currentVersion)) {
    return false
  }
  const minimum = requiredMinimumVersion(policy, currentVersion)
  return (minimum || policy?.forceUpdates === true) && compareVersions(version, currentVersion) > 0
    ? !minimum || compareVersions(version, minimum) >= 0
    : false
}

export function teamAllowsUpdate(
  policy: TeamUpdatePolicy | undefined,
  approval: TeamUpdateApproval | null,
  currentVersion: string,
  version: string,
  routineRelease: boolean
): boolean {
  if (policy?.disableUpdates === true && !policy.emergency) {
    // A required minimumVersion outranks disableUpdates, matching isTeamUpdatesDisabled;
    // only releases that satisfy the minimum may pass the veto.
    const minimum = requiredMinimumVersion(policy, currentVersion)
    if (minimum === undefined || compareVersions(version, minimum) < 0) {
      return false
    }
  }
  return (
    !managesUpdates(policy) ||
    (routineRelease &&
      sameTeamUpdatePolicy(approval?.policy, policy) &&
      approval?.tags.some((tag) => normalizeTagToVersion(tag) === version) === true)
  )
}

export function releaseSelectionPolicy({
  team,
  variant,
  version,
  includePrerelease,
  memberChannel,
  ignoreDelay,
  getUpdateDelayDays
}: {
  team: TeamUpdatePolicy | undefined
  variant: UpdateCheckVariant
  version: string
  includePrerelease: boolean
  memberChannel?: ReleaseChannel | null
  ignoreDelay: boolean
  getUpdateDelayDays: (() => number) | null
}): {
  isPerfCheck: boolean
  includePrerelease: boolean
  delayDays: number
  minimumVersion?: string
} {
  const isPerfCheck = variant === 'perf' && !managesUpdates(team)
  const minimumVersion = requiredMinimumVersion(team, version)
  const forced = team?.forceUpdates === true
  const usesMemberDelay = forced
    ? team.forceUsesMemberDelay === true || team.forceUpdateDelayDays === undefined
    : team?.updateDelayDays === undefined && !isPerfCheck && (!ignoreDelay || !!minimumVersion)
  let memberDelay = 0
  if (usesMemberDelay) {
    try {
      memberDelay = getUpdateDelayDays?.() ?? 0
    } catch {
      // A settings read failure must not block updates entirely.
    }
  }
  let delayDays = memberDelay
  if (forced) {
    const forceDelay = team.forceUpdateDelayDays
    delayDays = usesMemberDelay
      ? Math.min(memberDelay, forceDelay ?? memberDelay)
      : (forceDelay ?? 0)
  } else if (team?.updateDelayDays !== undefined) {
    delayDays = Math.min(team.updateDelayDays, 30)
  }
  return {
    isPerfCheck,
    includePrerelease:
      team?.updateChannel !== undefined
        ? team.updateChannel === 'rc'
        : isPerfCheck ||
          includePrerelease ||
          isPrereleaseVersion(version) ||
          ((forced || minimumVersion !== undefined) && memberChannel === 'rc'),
    delayDays,
    ...(minimumVersion ? { minimumVersion } : {})
  }
}

/** Stateless client check on updater.install: enforces disableUpdates and team version constraints. */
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
