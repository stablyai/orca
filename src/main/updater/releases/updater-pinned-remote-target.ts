import {
  getVersionChannel,
  hasDedicatedReleaseRepo,
  normalizeTagToVersion
} from '../../../shared/updater/release-channel'
import { updateDelayDaysToMs } from '../../../shared/updater/update-delay'
import { PROTOCOL_VERSION } from '../../daemon/protocol/daemon-protocol-version'
import { isHeldForDaemonProtocol } from './updater-daemon-protocol-hold'
import { holdForDaemonProtocol } from './updater-daemon-protocol-hold'
import { compareVersions, isPrereleaseVersion, isValidVersion } from './updater-fallback'
import { fetchNewerReleaseTagsWithReadiness, isPerfPrereleaseTag } from './updater-prerelease-feed'
import { managesUpdates, type TeamUpdatePolicy } from './updater-release-policy'
import { ReleaseFeedPreflightError } from '../lifecycle/updater-state'
import type { UpdateCheckVariant } from '../lifecycle/updater-types'
import {
  getPlatformManifestStatus,
  getReleaseDownloadUrl,
  type PlatformManifestStatus
} from './updater-release-readiness'

export type ElectronPinnedRemoteTargetResult =
  | { state: 'ready'; tag: string; url: string; allowPrerelease: boolean }
  | { state: 'not-available' }
  | { state: 'daemon-protocol-held'; tag: string }
  | { state: 'not-ready' }
  | { state: 'unavailable' }

export async function resolveElectronPinnedRemoteTarget({
  currentVersion,
  targetTag,
  team,
  includePrerelease,
  delayDays,
  minimumVersion,
  now = Date.now(),
  runningDaemonProtocolVersion = PROTOCOL_VERSION,
  probeManifest = getPlatformManifestStatus,
  fetchTeamCandidates = fetchNewerReleaseTagsWithReadiness
}: {
  currentVersion: string
  targetTag: string
  team: TeamUpdatePolicy | undefined
  includePrerelease: boolean
  delayDays: number
  minimumVersion?: string
  now?: number
  runningDaemonProtocolVersion?: number
  probeManifest?: (tag: string) => Promise<PlatformManifestStatus>
  fetchTeamCandidates?: typeof fetchNewerReleaseTagsWithReadiness
}): Promise<ElectronPinnedRemoteTargetResult> {
  const tag = targetTag.trim()
  const targetVersion = normalizeTagToVersion(tag)
  if (!tag || !isValidVersion(targetVersion) || !isValidVersion(currentVersion)) {
    return { state: 'not-available' }
  }
  const channel = getVersionChannel(targetVersion)
  if (!channel || hasDedicatedReleaseRepo(channel)) {
    return { state: 'not-available' }
  }
  // Remote updater.check targetTag pins forward updates only; downgrades require explicit dev switching.
  if (compareVersions(targetVersion, currentVersion) <= 0) {
    return { state: 'not-available' }
  }

  if (managesUpdates(team)) {
    if (isPerfPrereleaseTag(tag)) {
      return { state: 'not-available' }
    }
    if (!includePrerelease && isPrereleaseVersion(targetVersion)) {
      return { state: 'not-available' }
    }
    if (minimumVersion && compareVersions(targetVersion, minimumVersion) < 0) {
      return { state: 'not-available' }
    }
  }

  if (delayDays > 0) {
    const checkPrerelease = includePrerelease || isPrereleaseVersion(targetVersion)
    const checked = await fetchTeamCandidates(currentVersion, checkPrerelease ? 2 : 1, {
      includePrerelease: checkPrerelease,
      ...(minimumVersion ? { minimumVersion } : {}),
      minReleaseAgeMs: updateDelayDaysToMs(delayDays),
      now,
      runningDaemonProtocolVersion
    })
    const allowedByDelay =
      checked.tags.some((candidate) => normalizeTagToVersion(candidate) === targetVersion) ||
      checked.releaseDelay?.isTagOldEnough(tag) === true
    if (!allowedByDelay) {
      return { state: 'not-available' }
    }
  }

  const manifest = await probeManifest(tag)
  if (
    isHeldForDaemonProtocol(currentVersion, runningDaemonProtocolVersion, targetVersion, manifest)
  ) {
    return { state: 'daemon-protocol-held', tag }
  }
  if (manifest.readiness === 'not-ready') {
    return { state: 'not-ready' }
  }
  if (manifest.readiness === 'unavailable') {
    return { state: 'unavailable' }
  }
  return {
    state: 'ready',
    tag,
    url: getReleaseDownloadUrl(tag),
    allowPrerelease: isPrereleaseVersion(targetVersion)
  }
}

export async function pinElectronRemoteTargetFeed(options: {
  currentVersion: string
  targetTag: string
  variant: UpdateCheckVariant
  team: TeamUpdatePolicy | undefined
  includePrerelease: boolean
  delayDays: number
  minimumVersion?: string
  now: number
  isStillActive: () => boolean
  onBeforeApply: () => void
  onPinReady: (url: string, tag: string, allowPrerelease: boolean) => void
}): Promise<'ready' | 'not-available'> {
  const pinned = await resolveElectronPinnedRemoteTarget(options)
  if (!options.isStillActive()) {
    return 'not-available'
  }
  options.onBeforeApply()
  if (pinned.state === 'ready') {
    options.onPinReady(pinned.url, pinned.tag, pinned.allowPrerelease)
    return 'ready'
  }
  if (pinned.state === 'daemon-protocol-held') {
    return holdForDaemonProtocol(pinned.tag, options.currentVersion)
  }
  if (pinned.state === 'not-ready') {
    throw new ReleaseFeedPreflightError(
      'release-not-ready',
      options.variant,
      'Latest release artifacts are not ready'
    )
  }
  if (pinned.state === 'unavailable') {
    throw new ReleaseFeedPreflightError(
      'manifest-unavailable',
      options.variant,
      'Unable to resolve pinned release on GitHub'
    )
  }
  return 'not-available'
}
