import { normalizeTagToVersion, type ReleaseChannel } from '../../../shared/updater/release-channel'
import { updateDelayDaysToMs } from '../../../shared/updater/update-delay'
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
  type TeamUpdatePolicy
} from './updater-release-policy'
import {
  isLinuxHeadlessServerTarget,
  ORCA_SERVER_SHA256SUMS_ASSET,
  probeRemoteServerTagReadiness
} from './updater-release-readiness'
import {
  readMemberDelayDays,
  type EffectiveRemoteServerPolicy,
  type RemoteServerInstallCheckResult,
  type RemoteServerReleasePolicyDeps,
  type RemoteServerReleaseResolution,
  type RemoteServerReleaseTarget,
  type RemoteServerUpdatePolicyContext
} from './remote-server-update-approvals'

export * from './remote-server-update-approvals'
export { ORCA_SERVER_SHA256SUMS_ASSET, probeRemoteServerTagReadiness }

function buildRemoteServerOlderTagsFilter(target: RemoteServerReleaseTarget) {
  const headless = isLinuxHeadlessServerTarget(target)
  return {
    cacheKey: headless ? 'remote:linux-headless' : `remote:${target.hostPlatform ?? 'any'}`,
    platform: target.hostPlatform,
    hasInstallableAsset: headless
      ? (assetNames: readonly string[]) => assetNames.includes(ORCA_SERVER_SHA256SUMS_ASSET)
      : target.hostPlatform
        ? undefined
        : () => true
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
  if (
    (team?.disableUpdates === true && !team.emergency) ||
    (managesUpdates(team) && options?.includePerfPrerelease)
  ) {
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
    memberDelayDays,
    memberChannel: policyContext.memberChannel
  }
  if (deps.isRetired?.()) {
    return { kind: 'not-available', delayedUpdate: null, policy }
  }
  const policyEnforced = managesUpdates(team) || selection.delayDays > 0
  const now = deps.now ?? Date.now()
  const probeReadiness = deps.probeTagReadiness ?? probeRemoteServerTagReadiness
  const fetchTags = deps.fetchReleaseTags ?? fetchNewerReleaseTagsWithReadiness
  const olderTagsFilter = buildRemoteServerOlderTagsFilter(target)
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
      ...(deps.isRetired ? { isRetired: deps.isRetired } : {}),
      ...(deps.fetchFeedTags ? { fetchFeedTags: deps.fetchFeedTags } : {}),
      ...(deps.fetchOlderTags ? { fetchOlderTags: deps.fetchOlderTags } : { olderTagsFilter })
    }
  )
  if (deps.isRetired?.()) {
    return { kind: 'not-available', delayedUpdate: null, policy }
  }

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

  const newerApprovedTags = releaseTagsResult.tags.filter(
    (tag) => compareVersions(normalizeTagToVersion(tag), target.currentVersion) > 0
  )
  const primaryTag = newerApprovedTags[0] ?? null
  if (primaryTag) {
    return targetResolution(primaryTag, newerApprovedTags, policy, delayedUpdate)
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
            probeTagReadiness: (tag) =>
              deps.isRetired?.()
                ? Promise.resolve({ readiness: 'unavailable', daemonProtocolVersion: null })
                : probeReadiness(tag, target),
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

/** Revalidate an already-downloaded version against current policy when no check approval is in memory. */
export async function revalidateDownloadedRemoteServerUpdate(
  target: RemoteServerReleaseTarget,
  downloadedVersion: string,
  policyContext: RemoteServerUpdatePolicyContext,
  deps: RemoteServerReleasePolicyDeps = {}
): Promise<RemoteServerInstallCheckResult> {
  const normalizedDownloaded = normalizeTagToVersion(downloadedVersion.trim())
  if (!isValidVersion(normalizedDownloaded) || !isValidVersion(target.currentVersion)) {
    return { allowed: false, reason: 'invalid-version' }
  }
  if (compareVersions(normalizedDownloaded, target.currentVersion) <= 0) {
    return { allowed: false, reason: 'unapproved-version' }
  }

  const currentTeam = applyEmergencyUpdateFloor(
    policyContext.teamPolicy,
    policyContext.emergencyFloor,
    target.currentVersion
  )
  const memberDelayDays = readMemberDelayDays(policyContext.getUpdateDelayDays)
  const variant = getRemoteCheckVariant(currentTeam, policyContext.memberChannel, undefined)
  const selection = releaseSelectionPolicy({
    team: currentTeam,
    variant,
    version: target.currentVersion,
    includePrerelease: variant === 'prerelease' || variant === 'perf',
    memberChannel: policyContext.memberChannel,
    ignoreDelay: false,
    getUpdateDelayDays: () => memberDelayDays
  })

  if (isPerfPrereleaseTag(normalizedDownloaded)) {
    return { allowed: false, reason: 'unapproved-version' }
  }
  if (currentTeam?.disableUpdates === true && !currentTeam.emergency) {
    return { allowed: false, reason: 'policy-changed' }
  }
  if (managesUpdates(currentTeam)) {
    if (!selection.includePrerelease && isPrereleaseVersion(normalizedDownloaded)) {
      return { allowed: false, reason: 'policy-changed' }
    }
    if (
      selection.minimumVersion &&
      compareVersions(normalizedDownloaded, selection.minimumVersion) < 0
    ) {
      return { allowed: false, reason: 'policy-changed' }
    }
  } else if (
    policyContext.memberChannel === 'stable' &&
    isPrereleaseVersion(normalizedDownloaded)
  ) {
    return { allowed: false, reason: 'policy-changed' }
  }

  if (selection.delayDays <= 0) {
    return { allowed: true }
  }
  if (deps.isRetired?.()) {
    return { allowed: false, reason: 'policy-changed' }
  }

  const now = deps.now ?? Date.now()
  const fetchTags = deps.fetchReleaseTags ?? fetchNewerReleaseTagsWithReadiness
  const releaseTagsResult = await fetchTags(target.currentVersion, 1, {
    includePrerelease: selection.includePrerelease || isPrereleaseVersion(normalizedDownloaded),
    ...(selection.minimumVersion ? { minimumVersion: selection.minimumVersion } : {}),
    minReleaseAgeMs: updateDelayDaysToMs(selection.delayDays),
    requiredDelayVersion: normalizedDownloaded,
    now,
    probeTagReadiness: async () => ({ readiness: 'ready', daemonProtocolVersion: null }),
    skipDaemonProtocolHold: true,
    ...(deps.isRetired ? { isRetired: deps.isRetired } : {}),
    ...(deps.fetchFeedTags ? { fetchFeedTags: deps.fetchFeedTags } : {}),
    ...(deps.fetchOlderTags
      ? { fetchOlderTags: deps.fetchOlderTags }
      : { olderTagsFilter: buildRemoteServerOlderTagsFilter(target) })
  })
  if (deps.isRetired?.()) {
    return { allowed: false, reason: 'policy-changed' }
  }
  const releaseDelay = releaseTagsResult.releaseDelay
  if (!releaseDelay) {
    return { allowed: false, reason: 'unapproved-version' }
  }
  const allowedByDelay =
    releaseTagsResult.tags.some((tag) => normalizeTagToVersion(tag) === normalizedDownloaded) ||
    releaseDelay.isTagOldEnough(`v${normalizedDownloaded}`) ||
    releaseDelay.isTagOldEnough(normalizedDownloaded)
  return allowedByDelay ? { allowed: true } : { allowed: false, reason: 'policy-changed' }
}
