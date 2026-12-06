import {
  getVersionChannel,
  hasDedicatedReleaseRepo,
  normalizeTagToVersion,
  type ReleaseChannel
} from '../../../shared/updater/release-channel'
import { updateDelayDaysToMs } from '../../../shared/updater/update-delay'
import type { DelayedUpdate } from '../../../shared/updater/update-status-types'
import { PROTOCOL_VERSION } from '../../daemon/protocol/daemon-protocol-version'
import type { UpdateCheckVariant } from '../lifecycle/updater-types'
import { isHeldForDaemonProtocol } from './updater-daemon-protocol-hold'
import { compareVersions, isPrereleaseVersion, isValidVersion } from './updater-fallback'
import { fetchNewerReleaseTagsWithReadiness, isPerfPrereleaseTag } from './updater-prerelease-feed'
import { fetchOlderReleaseTags, isReleaseOldEnough, toDelayedUpdate } from './updater-release-delay'
import {
  applyEmergencyUpdateFloor,
  isTeamUpdatesDisabled,
  managesUpdates,
  releaseSelectionPolicy,
  requiredMinimumVersion,
  type TeamUpdatePolicy
} from './updater-release-policy'
import {
  getPlatformManifestStatus,
  getRemoteServerReleaseAssets,
  type PlatformManifestStatus,
  type RemoteServerReleaseKind
} from './updater-release-readiness'

export type HostPinnedTargetResult =
  | { kind: 'ready'; tag: string; includePrerelease: boolean; delayedUpdate: DelayedUpdate | null }
  | { kind: 'not-available'; delayedUpdate: DelayedUpdate | null }
  | { kind: 'invalid-tag'; tag: string }
  | { kind: 'not-ready'; channel: UpdateCheckVariant }
  | { kind: 'unavailable' }
  | { kind: 'daemon-protocol-held'; tag: string }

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
    isPerfPrereleaseTag(expected) ||
    (effectiveTeam?.updateChannel === 'stable' && channel !== 'stable')
  ) {
    return 'policy-blocked'
  }
  const minimum = requiredMinimumVersion(effectiveTeam, currentVersion)
  return minimum && compareVersions(expected, minimum) < 0 ? 'policy-blocked' : 'allow'
}

/** Verifies an already-downloaded version still clears the active team release delay before install. */
export async function isPinnedInstallAllowedByDelay(options: {
  currentVersion: string
  expectedVersion: string
  hostPlatform?: NodeJS.Platform
  hostArch?: string
  hostKind?: RemoteServerReleaseKind
  team: TeamUpdatePolicy | undefined
  memberChannel: ReleaseChannel | null
  getUpdateDelayDays: (() => number) | null
  fetchReleaseTags?: typeof fetchNewerReleaseTagsWithReadiness
  now?: () => number
  signal?: AbortSignal
}): Promise<boolean> {
  if (!managesUpdates(options.team)) {
    return true
  }
  const selection = releaseSelectionPolicy({
    team: options.team,
    variant: 'default',
    version: options.currentVersion,
    includePrerelease: isPrereleaseVersion(options.expectedVersion),
    memberChannel: options.memberChannel,
    ignoreDelay: false,
    getUpdateDelayDays: options.getUpdateDelayDays
  })
  if (selection.delayDays <= 0) {
    return true
  }
  const tag = `v${normalizeTagToVersion(options.expectedVersion)}`
  const now = (options.now ?? Date.now)()
  const minReleaseAgeMs = updateDelayDaysToMs(selection.delayDays)
  const releaseAssets = getRemoteServerReleaseAssets(
    options.hostKind ?? 'app',
    options.hostPlatform,
    options.hostArch
  )
  if (releaseAssets === null) {
    return false
  }
  const requiredAsset =
    releaseAssets.length === 1
      ? releaseAssets[0]
      : releaseAssets.length > 1
        ? releaseAssets
        : undefined
  const fetchTags = options.fetchReleaseTags ?? fetchNewerReleaseTagsWithReadiness
  const result = await fetchTags(options.currentVersion, 1, {
    includePrerelease: selection.includePrerelease,
    ...(selection.minimumVersion ? { minimumVersion: selection.minimumVersion } : {}),
    minReleaseAgeMs,
    now,
    probeManifestStatus: async () => ({ readiness: 'ready', daemonProtocolVersion: null }),
    ...(options.hostPlatform ? { platform: options.hostPlatform } : {}),
    ...(options.hostArch ? { arch: options.hostArch } : {}),
    ...(requiredAsset ? { requiredAsset } : {}),
    skipDaemonProtocolHold: true,
    signal: options.signal
  })
  if (!result.releaseDelay) {
    return false
  }
  if (
    result.releaseDelay.isTagOldEnough(tag) ||
    (selection.minimumVersion !== undefined && result.tags.includes(tag))
  ) {
    return true
  }
  // If the feed already contains this tag (e.g. a recent Atom update) and rejected it, never override with an older REST published_at.
  if (result.releaseDelay.heldRelease?.tag === tag || result.releaseDelay.hasTag?.(tag)) {
    return false
  }
  // A staged update evicted from Atom by newer aged-out releases still clears the delay once found in REST history.
  const older = await fetchOlderReleaseTags(
    (list) => list.some((entry) => entry.tag === tag),
    now,
    {
      platform: options.hostPlatform,
      arch: options.hostArch,
      requiredAsset,
      signal: options.signal
    }
  )
  const staged = older?.find((entry) => entry.tag === tag)
  return staged !== undefined && isReleaseOldEnough(staged, now - minReleaseAgeMs)
}

export async function resolveHostPinnedRemoteTarget(options: {
  rawTag: string
  currentVersion: string
  variant: UpdateCheckVariant
  team: TeamUpdatePolicy | undefined
  includePrereleaseActive: boolean
  memberChannel: ReleaseChannel | null
  getUpdateDelayDays: (() => number) | null
  isStillActive: () => boolean
  probeManifest?: (tag: string) => Promise<PlatformManifestStatus>
  fetchAgeTags?: typeof fetchNewerReleaseTagsWithReadiness
  runningDaemonProtocolVersion?: number
}): Promise<HostPinnedTargetResult> {
  const tag = options.rawTag.trim()
  const version = normalizeTagToVersion(tag)
  if (!isValidVersion(version)) {
    return { kind: 'invalid-tag', tag }
  }
  if (compareVersions(version, options.currentVersion) <= 0) {
    return { kind: 'not-available', delayedUpdate: null }
  }
  const isPrerelease = isPrereleaseVersion(version)
  const isPerf = isPerfPrereleaseTag(tag)
  let includePrerelease = isPrerelease
  let delayedUpdate: DelayedUpdate | null = null
  if (managesUpdates(options.team)) {
    const selection = releaseSelectionPolicy({
      team: options.team,
      variant: options.variant,
      version: options.currentVersion,
      includePrerelease: options.includePrereleaseActive || isPrerelease,
      memberChannel: options.memberChannel,
      ignoreDelay: false,
      getUpdateDelayDays: options.getUpdateDelayDays
    })
    includePrerelease = selection.includePrerelease
    if (
      isPerf ||
      (isPrerelease && !selection.includePrerelease) ||
      (selection.minimumVersion && compareVersions(version, selection.minimumVersion) < 0)
    ) {
      return { kind: 'not-available', delayedUpdate: null }
    }
    if (selection.delayDays > 0) {
      const fetchAge = options.fetchAgeTags ?? fetchNewerReleaseTagsWithReadiness
      // Age check only: skip probing unrelated manifests when the target tag is already pinned.
      const ageResult = await fetchAge(options.currentVersion, 1, {
        includePrerelease: selection.includePrerelease,
        ...(selection.minimumVersion ? { minimumVersion: selection.minimumVersion } : {}),
        minReleaseAgeMs: updateDelayDaysToMs(selection.delayDays),
        probeManifestStatus: async () => ({ readiness: 'ready', daemonProtocolVersion: null }),
        skipDaemonProtocolHold: true
      })
      if (!options.isStillActive()) {
        return { kind: 'not-available', delayedUpdate: null }
      }
      delayedUpdate = toDelayedUpdate(ageResult.releaseDelay?.heldRelease, selection.delayDays)
      if (!ageResult.releaseDelay) {
        return { kind: 'unavailable' }
      }
      const allowedByMinimum =
        selection.minimumVersion !== undefined && ageResult.tags.includes(tag)
      if (!ageResult.releaseDelay.isTagOldEnough(tag) && !allowedByMinimum) {
        return { kind: 'not-available', delayedUpdate }
      }
    }
  } else if (isPerf && options.variant !== 'perf') {
    return { kind: 'not-available', delayedUpdate: null }
  }
  if (!options.isStillActive()) {
    return { kind: 'not-available', delayedUpdate }
  }
  const manifest = await (options.probeManifest ?? getPlatformManifestStatus)(tag)
  if (!options.isStillActive()) {
    return { kind: 'not-available', delayedUpdate }
  }
  if (manifest.readiness === 'not-ready') {
    return {
      kind: 'not-ready',
      channel: isPerf ? 'perf' : isPrerelease ? 'prerelease' : 'default'
    }
  }
  if (manifest.readiness === 'unavailable') {
    return { kind: 'unavailable' }
  }
  if (
    isHeldForDaemonProtocol(
      options.currentVersion,
      options.runningDaemonProtocolVersion ?? PROTOCOL_VERSION,
      version,
      manifest
    )
  ) {
    return { kind: 'daemon-protocol-held', tag }
  }
  return { kind: 'ready', tag, includePrerelease, delayedUpdate }
}
