import type { UpdateInfo } from 'electron-updater'
import { normalizeTagToVersion, type ReleaseChannel } from '../../../shared/updater/release-channel'
import { updateDelayDaysToMs } from '../../../shared/updater/update-delay'
import { updateInfoDaemonProtocolError } from '../releases/updater-daemon-protocol-hold'
import { compareVersions, isValidVersion } from '../releases/updater-fallback'
import { fetchLatestStableReleaseTag } from '../releases/updater-latest-stable-release'
import { fetchNewerReleaseTagsWithReadiness } from '../releases/updater-prerelease-feed'
import { releaseSelectionPolicy, type TeamUpdatePolicy } from '../releases/updater-release-policy'
import { getReleaseDownloadUrl } from '../releases/updater-release-readiness'
import { getUnsupportedSystemUpdate } from '../releases/updater-system-requirement'

export type OneHopFeedResolution =
  | { kind: 'ready'; feedUrl: string; targetVersion: string; includePrerelease: boolean }
  | { kind: 'no-update' }
  | { kind: 'unavailable'; detail?: string }

export async function resolveDefaultOneHopFeed(params: {
  currentVersion: string
  teamPolicy?: TeamUpdatePolicy
  releaseChannelOverride: ReleaseChannel | null
  updateDelayDays: number
  signal: AbortSignal
}): Promise<OneHopFeedResolution> {
  if (params.signal.aborted) {
    return { kind: 'unavailable', detail: 'aborted' }
  }
  const { includePrerelease, delayDays, minimumVersion } = releaseSelectionPolicy({
    team: params.teamPolicy,
    variant: 'default',
    version: params.currentVersion,
    includePrerelease: false,
    memberChannel: params.releaseChannelOverride,
    ignoreDelay: false,
    getUpdateDelayDays: () => params.updateDelayDays
  })
  const now = Date.now()
  const result = await fetchNewerReleaseTagsWithReadiness(params.currentVersion, 1, {
    includePrerelease,
    ...(minimumVersion ? { minimumVersion } : {}),
    ...(delayDays > 0 ? { minReleaseAgeMs: updateDelayDaysToMs(delayDays), now } : {}),
    signal: params.signal
  })
  if (params.signal.aborted) {
    return { kind: 'unavailable', detail: 'aborted' }
  }
  if (delayDays > 0 && !result.releaseDelay) {
    return { kind: 'unavailable', detail: 'unknown-release-age' }
  }
  const newerTag = result.tags[0] ?? null
  if (newerTag) {
    return {
      kind: 'ready',
      feedUrl: getReleaseDownloadUrl(newerTag),
      targetVersion: normalizeTagToVersion(newerTag),
      includePrerelease
    }
  }
  if (result.state === 'not-ready') {
    if (
      result.lastGoodTag &&
      compareVersions(normalizeTagToVersion(result.lastGoodTag), params.currentVersion) > 0
    ) {
      return {
        kind: 'ready',
        feedUrl: getReleaseDownloadUrl(result.lastGoodTag),
        targetVersion: normalizeTagToVersion(result.lastGoodTag),
        includePrerelease
      }
    }
    return { kind: 'unavailable', detail: 'release-not-ready' }
  }
  if (result.state === 'no-newer') {
    return { kind: 'no-update' }
  }
  if (result.releaseDelay?.heldRelease || includePrerelease || minimumVersion || delayDays > 0) {
    return {
      kind: 'unavailable',
      detail: result.state === 'unavailable' ? result.unavailableReason : 'unavailable'
    }
  }
  const latest = await fetchLatestStableReleaseTag(params.currentVersion, undefined, {
    signal: params.signal
  })
  if (params.signal.aborted) {
    return { kind: 'unavailable', detail: 'aborted' }
  }
  if (latest.daemonProtocolHeldTag) {
    return { kind: 'no-update' }
  }
  if (!latest.tag) {
    return { kind: 'unavailable', detail: 'latest-stable-unavailable' }
  }
  const latestVersion = normalizeTagToVersion(latest.tag)
  if (compareVersions(latestVersion, params.currentVersion) <= 0) {
    return { kind: 'no-update' }
  }
  return {
    kind: 'ready',
    feedUrl: getReleaseDownloadUrl(latest.tag),
    targetVersion: latestVersion,
    includePrerelease: false
  }
}

export function validateOneHopUpdateInfo(info: UpdateInfo, currentVersion: string): string | null {
  if (!info.version || !isValidVersion(info.version)) {
    return 'invalid-target-version'
  }
  if (compareVersions(info.version, currentVersion) <= 0) {
    return 'not-newer'
  }
  const daemonProtocolError = updateInfoDaemonProtocolError(info)
  if (daemonProtocolError) {
    return daemonProtocolError.message
  }
  if (getUnsupportedSystemUpdate(info, currentVersion)) {
    return 'unsupported-system'
  }
  return null
}
