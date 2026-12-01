import {
  getUpdateManifestNamesForPlatform,
  normalizeTagToVersion,
  type ReleaseChannel
} from '../../../shared/updater/release-channel'
import { normalizeUpdateDelayDays, updateDelayDaysToMs } from '../../../shared/updater/update-delay'
import type { DelayedUpdate, UpdateCheckOptions } from '../../../shared/updater/update-status-types'
import { updaterFailureText } from '../../../shared/updater/updater-failure-copy'
import type { UpdateCheckVariant } from '../lifecycle/updater-types'
import { compareVersions, isPrereleaseVersion, isValidVersion } from './updater-fallback'
import { fetchLatestStableReleaseTag } from './updater-latest-stable-release'
import { fetchNewerReleaseTagsWithReadiness, isPerfPrereleaseTag } from './updater-prerelease-feed'
import { toDelayedUpdate } from './updater-release-delay'
import {
  applyEmergencyUpdateFloor,
  managesUpdates,
  releaseSelectionPolicy,
  sameTeamUpdatePolicy,
  teamAllowsUpdate,
  type TeamUpdatePolicy
} from './updater-release-policy'
import {
  getAnyReleaseAssetReadiness,
  type PlatformManifestStatus
} from './updater-release-readiness'
import type {
  EffectiveRemoteServerPolicy,
  RemoteServerInstallCheckResult,
  RemoteServerReleasePolicyDeps,
  RemoteServerReleaseResolution,
  RemoteServerReleaseTarget,
  RemoteServerUpdateApproval,
  RemoteServerUpdatePolicyContext
} from './remote-server-update-approvals'

export * from './remote-server-update-approvals'

export const ORCA_SERVER_SHA256SUMS_ASSET = 'orca-server-sha256sums.txt'

function isLinuxHeadlessServerTarget(target: RemoteServerReleaseTarget): boolean {
  return target.hostPlatform === 'linux' && target.installMode === 'supervised-headless-serve'
}

export function probeRemoteServerTagReadiness(
  tag: string,
  target: RemoteServerReleaseTarget
): Promise<PlatformManifestStatus> {
  const assets = isLinuxHeadlessServerTarget(target)
    ? [ORCA_SERVER_SHA256SUMS_ASSET]
    : target.hostPlatform
      ? getUpdateManifestNamesForPlatform(target.hostPlatform)
      : []
  return getAnyReleaseAssetReadiness(tag, assets)
}

function readMemberDelayDays(getUpdateDelayDays: (() => number) | null): number {
  if (!getUpdateDelayDays) {
    return 0
  }
  try {
    return normalizeUpdateDelayDays(getUpdateDelayDays())
  } catch {
    return 0
  }
}

function getRemoteCheckVariant(
  team: TeamUpdatePolicy | undefined,
  memberChannel: ReleaseChannel | null,
  options?: UpdateCheckOptions
): UpdateCheckVariant {
  if (team?.updateChannel) {
    return team.updateChannel === 'rc' ? 'prerelease' : 'default'
  }
  return options?.includePerfPrerelease
    ? 'perf'
    : options?.includePrerelease || memberChannel === 'rc'
      ? 'prerelease'
      : 'default'
}

function targetResolution(
  tag: string,
  approvedTags: readonly string[],
  policy: EffectiveRemoteServerPolicy,
  delayedUpdate: DelayedUpdate | null
): RemoteServerReleaseResolution {
  return {
    kind: 'target',
    targetTag: tag,
    targetVersion: normalizeTagToVersion(tag),
    approvedTags,
    policy,
    delayedUpdate
  }
}

export async function resolveRemoteServerReleaseTarget(
  target: RemoteServerReleaseTarget,
  options: UpdateCheckOptions | undefined,
  policyContext: RemoteServerUpdatePolicyContext,
  deps: RemoteServerReleasePolicyDeps = {}
): Promise<RemoteServerReleaseResolution> {
  const memberDelayDays = readMemberDelayDays(policyContext.getUpdateDelayDays)
  const rawTeam = policyContext.teamPolicy
  if (!isValidVersion(target.currentVersion)) {
    return {
      kind: 'unavailable',
      reason: 'invalid-version',
      message: 'Remote server version is not valid semver.',
      policyEnforced: managesUpdates(rawTeam) || memberDelayDays > 0
    }
  }

  const team = applyEmergencyUpdateFloor(
    rawTeam,
    policyContext.emergencyFloor,
    target.currentVersion
  )
  if (managesUpdates(team) && options?.includePerfPrerelease) {
    return {
      kind: 'refused',
      code: 'teamUpdatePolicy',
      message: updaterFailureText('teamUpdatePolicy')
    }
  }

  const variant = getRemoteCheckVariant(team, policyContext.memberChannel, options)
  const ignoreDelay = Boolean(options?.ignoreUpdateDelay)
  const selection = releaseSelectionPolicy({
    team,
    variant,
    version: target.currentVersion,
    includePrerelease: variant === 'prerelease' || variant === 'perf',
    memberChannel: policyContext.memberChannel,
    ignoreDelay,
    getUpdateDelayDays: () => memberDelayDays
  })
  const policy: EffectiveRemoteServerPolicy = {
    team,
    ...selection,
    ignoreDelay,
    memberDelayDays
  }
  const policyEnforced = managesUpdates(team) || selection.delayDays > 0
  const now = deps.now ?? Date.now()
  const probeReadiness = deps.probeTagReadiness ?? probeRemoteServerTagReadiness
  const fetchTags = deps.fetchReleaseTags ?? fetchNewerReleaseTagsWithReadiness
  const headless = isLinuxHeadlessServerTarget(target)
  const olderTagsFilter = {
    cacheKey: headless ? 'remote:linux-headless' : `remote:${target.hostPlatform ?? 'any'}`,
    platform: target.hostPlatform,
    hasInstallableAsset: headless
      ? (assetNames: readonly string[]) => assetNames.includes(ORCA_SERVER_SHA256SUMS_ASSET)
      : target.hostPlatform
        ? undefined
        : () => true
  }
  const releaseTagsResult = await fetchTags(
    target.currentVersion,
    selection.includePrerelease ? 2 : 1,
    {
      includePrerelease: selection.includePrerelease,
      ...(selection.isPerfCheck ? { releaseFilter: 'perf' as const } : {}),
      ...(selection.minimumVersion ? { minimumVersion: selection.minimumVersion } : {}),
      ...(selection.delayDays > 0
        ? { minReleaseAgeMs: updateDelayDaysToMs(selection.delayDays), now }
        : {}),
      probeTagReadiness: (tag) => probeReadiness(tag, target),
      skipDaemonProtocolHold: true,
      ...(deps.fetchFeedTags ? { fetchFeedTags: deps.fetchFeedTags } : {}),
      ...(deps.fetchOlderTags ? { fetchOlderTags: deps.fetchOlderTags } : { olderTagsFilter })
    }
  )

  const releaseDelay = releaseTagsResult.releaseDelay
  const delayedUpdate = toDelayedUpdate(releaseDelay?.heldRelease, selection.delayDays)
  if (selection.delayDays > 0 && !releaseDelay) {
    return {
      kind: 'unavailable',
      reason: 'feed-unavailable',
      message: 'Unable to determine release age for update delay policy.',
      policyEnforced: true
    }
  }

  const primaryTag = releaseTagsResult.tags[0] ?? null
  if (primaryTag) {
    return targetResolution(primaryTag, releaseTagsResult.tags, policy, delayedUpdate)
  }

  if (releaseTagsResult.state === 'not-ready') {
    const lastGoodTag = releaseTagsResult.lastGoodTag
    if (
      lastGoodTag &&
      compareVersions(normalizeTagToVersion(lastGoodTag), target.currentVersion) > 0
    ) {
      return targetResolution(lastGoodTag, [lastGoodTag], policy, delayedUpdate)
    }
    return { kind: 'not-available', delayedUpdate, policy }
  }

  if (releaseTagsResult.state === 'unavailable') {
    return {
      kind: 'unavailable',
      reason: 'feed-unavailable',
      message: 'Unable to resolve allowed server releases.',
      policyEnforced
    }
  }

  if (
    !selection.includePrerelease &&
    !selection.isPerfCheck &&
    !selection.minimumVersion &&
    !releaseDelay?.heldRelease
  ) {
    const stableTag = deps.fetchLatestStableTag
      ? await deps.fetchLatestStableTag(target)
      : (
          await fetchLatestStableReleaseTag(target.currentVersion, undefined, {
            probeTagReadiness: (tag) => probeReadiness(tag, target),
            skipDaemonProtocolHold: true
          })
        ).tag
    if (stableTag) {
      const stableVersion = normalizeTagToVersion(stableTag)
      const newer =
        isValidVersion(stableVersion) &&
        !isPrereleaseVersion(stableVersion) &&
        compareVersions(stableVersion, target.currentVersion) > 0
      if (newer && (!releaseDelay || releaseDelay.isTagOldEnough(stableTag))) {
        return targetResolution(stableTag, [stableTag], policy, delayedUpdate)
      }
    }
  }

  return { kind: 'not-available', delayedUpdate, policy }
}

export function canInstallRemoteServerUpdate(
  serverCurrentVersion: string,
  downloadedVersion: string,
  policyContext: RemoteServerUpdatePolicyContext,
  approval: RemoteServerUpdateApproval | null
): RemoteServerInstallCheckResult {
  const normalizedDownloaded = normalizeTagToVersion(downloadedVersion.trim())
  if (!isValidVersion(normalizedDownloaded) || !isValidVersion(serverCurrentVersion)) {
    return { allowed: false, reason: 'invalid-version' }
  }

  const currentTeam = applyEmergencyUpdateFloor(
    policyContext.teamPolicy,
    policyContext.emergencyFloor,
    serverCurrentVersion
  )
  const currentMemberDelayDays = readMemberDelayDays(policyContext.getUpdateDelayDays)
  const matchingApproval =
    approval !== null && approval.serverCurrentVersion === serverCurrentVersion ? approval : null

  if (managesUpdates(currentTeam)) {
    if (!matchingApproval) {
      return { allowed: false, reason: 'unapproved-version' }
    }
    const allowedByTeam = teamAllowsUpdate(
      currentTeam,
      { policy: matchingApproval.policy.team, tags: matchingApproval.tags },
      normalizedDownloaded,
      !matchingApproval.policy.isPerfCheck
    )
    if (!allowedByTeam) {
      return {
        allowed: false,
        reason: sameTeamUpdatePolicy(matchingApproval.policy.team, currentTeam)
          ? 'unapproved-version'
          : 'policy-changed'
      }
    }
    const currentSelection = releaseSelectionPolicy({
      team: currentTeam,
      variant: currentTeam?.updateChannel === 'rc' ? 'prerelease' : 'default',
      version: serverCurrentVersion,
      includePrerelease: matchingApproval.policy.includePrerelease,
      memberChannel: policyContext.memberChannel,
      ignoreDelay: false,
      getUpdateDelayDays: () => currentMemberDelayDays
    })
    return currentSelection.delayDays > matchingApproval.policy.delayDays
      ? { allowed: false, reason: 'policy-changed' }
      : { allowed: true }
  }

  if (currentMemberDelayDays > 0) {
    if (
      !matchingApproval ||
      !matchingApproval.tags.some((tag) => normalizeTagToVersion(tag) === normalizedDownloaded)
    ) {
      return { allowed: false, reason: 'unapproved-version' }
    }
    const delaySatisfied =
      matchingApproval.policy.delayDays >= currentMemberDelayDays ||
      (matchingApproval.policy.ignoreDelay &&
        matchingApproval.policy.memberDelayDays === currentMemberDelayDays)
    if (!delaySatisfied) {
      return { allowed: false, reason: 'policy-changed' }
    }
  }

  if (matchingApproval) {
    if (!matchingApproval.policy.includePrerelease && isPrereleaseVersion(normalizedDownloaded)) {
      return { allowed: false, reason: 'unapproved-version' }
    }
    if (!matchingApproval.policy.isPerfCheck && isPerfPrereleaseTag(normalizedDownloaded)) {
      return { allowed: false, reason: 'unapproved-version' }
    }
  }

  if (policyContext.memberChannel === 'stable' && isPrereleaseVersion(normalizedDownloaded)) {
    return { allowed: false, reason: 'policy-changed' }
  }

  return { allowed: true }
}
