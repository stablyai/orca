import parse from 'semver/functions/parse'
import type { UpdateStatus } from '../../../shared/updater/update-status-types'
import {
  compareAppVersions,
  isPrereleaseAppVersion,
  isValidAppVersion
} from '../../../shared/app-lifecycle/identity/app-version'

function parseComparableSemver(value: string) {
  const parsed = parse(value.trim().replace(/^V/, 'v'))
  // Keep numeric identifiers outside the safe integer range exact.
  return parsed?.prerelease.some((id) => typeof id === 'string' && /^\d+$/.test(id)) ? null : parsed
}

export function compareVersions(left: string, right: string): number {
  const leftSemver = parseComparableSemver(left)
  const rightSemver = parseComparableSemver(right)
  return leftSemver && rightSemver
    ? leftSemver.compare(rightSemver)
    : compareAppVersions(left, right)
}
export const isPrereleaseVersion = isPrereleaseAppVersion
export const isValidVersion = isValidAppVersion

export function statusesEqual(left: UpdateStatus, right: UpdateStatus): boolean {
  if (
    left.source !== right.source ||
    left.automaticDownload !== right.automaticDownload ||
    left.installOnQuit !== right.installOnQuit ||
    left.requiredByTeam !== right.requiredByTeam ||
    left.requiredByOrca !== right.requiredByOrca
  ) {
    return false
  }
  switch (left.state) {
    case 'idle':
      return right.state === 'idle'
    case 'checking':
      return right.state === 'checking' && left.userInitiated === right.userInitiated
    case 'not-available':
      return (
        right.state === 'not-available' &&
        left.userInitiated === right.userInitiated &&
        left.delayedUpdate?.version === right.delayedUpdate?.version &&
        left.delayedUpdate?.availableAt === right.delayedUpdate?.availableAt &&
        left.delayedUpdate?.releasedAt === right.delayedUpdate?.releasedAt &&
        left.delayedUpdate?.delayDays === right.delayedUpdate?.delayDays &&
        left.unsupportedSystemUpdate?.version === right.unsupportedSystemUpdate?.version &&
        left.unsupportedSystemUpdate?.minimumMacosVersion ===
          right.unsupportedSystemUpdate?.minimumMacosVersion
      )
    case 'available':
      return (
        right.state === 'available' &&
        left.version === right.version &&
        left.activeNudgeId === right.activeNudgeId &&
        left.releaseUrl === right.releaseUrl &&
        Boolean(left.externallyManaged) === Boolean(right.externallyManaged) &&
        // Changelog objects are recreated per check; dedupe by presence rather than reference.
        Boolean(left.changelog) === Boolean(right.changelog)
      )
    case 'downloading':
      return (
        right.state === 'downloading' &&
        left.version === right.version &&
        left.activeNudgeId === right.activeNudgeId &&
        left.percent === right.percent
      )
    case 'downloaded':
      return (
        right.state === 'downloaded' &&
        left.version === right.version &&
        left.activeNudgeId === right.activeNudgeId &&
        left.releaseUrl === right.releaseUrl &&
        left.automaticInstallHeld === right.automaticInstallHeld &&
        left.teamRestart?.phase === right.teamRestart?.phase &&
        left.teamRestart?.deadlineAt === right.teamRestart?.deadlineAt &&
        (left.teamRestart?.phase !== 'countdown' ||
          (right.teamRestart?.phase === 'countdown' &&
            left.teamRestart.countdownEndsAt === right.teamRestart.countdownEndsAt))
      )
    case 'error':
      return (
        right.state === 'error' &&
        left.message === right.message &&
        left.failurePhase === right.failurePhase &&
        left.version === right.version &&
        left.retryable === right.retryable &&
        left.retryAction === right.retryAction &&
        left.userInitiated === right.userInitiated &&
        left.activeNudgeId === right.activeNudgeId &&
        // Recovery identity fences async actions, so same-valued recaptures must reach the renderer.
        left.recovery === right.recovery
      )
  }
}

export function isGitHubReleaseTransitionFailure(normalizedMessage: string): boolean {
  return (
    normalizedMessage.includes('unable to find latest version on github') ||
    normalizedMessage.includes('cannot find channel') ||
    normalizedMessage.includes('latest.yml') ||
    normalizedMessage.includes('latest-arm64.yml') ||
    normalizedMessage.includes('stable.yml') ||
    normalizedMessage.includes('stable-arm64.yml') ||
    normalizedMessage.includes('latest-mac.yml') ||
    normalizedMessage.includes('no published versions on github')
  )
}

export function isMissingUpdateManifestFailure(message: string): boolean {
  const normalizedMessage = message.toLowerCase()
  return (
    normalizedMessage.includes('404') &&
    (normalizedMessage.includes('cannot find channel') ||
      normalizedMessage.includes('latest.yml') ||
      normalizedMessage.includes('latest-arm64.yml') ||
      normalizedMessage.includes('stable.yml') ||
      normalizedMessage.includes('stable-arm64.yml') ||
      normalizedMessage.includes('latest-mac.yml') ||
      normalizedMessage.includes('latest-linux.yml'))
  )
}

export function isMissingReleaseArtifactFailure(message: string, sourceError?: unknown): boolean {
  if (sourceError && typeof sourceError === 'object') {
    const statusCode = 'statusCode' in sourceError ? sourceError.statusCode : undefined
    const code = 'code' in sourceError ? sourceError.code : undefined
    if (
      statusCode === 404 ||
      code === 'HTTP_ERROR_404' ||
      code === 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND' ||
      code === 'ERR_UPDATER_ASSET_NOT_FOUND'
    ) {
      return true
    }
  }
  const normalizedMessage = message.toLowerCase()
  return (
    isMissingUpdateManifestFailure(message) ||
    normalizedMessage.includes('err_updater_channel_file_not_found') ||
    normalizedMessage.includes('err_updater_asset_not_found') ||
    normalizedMessage.includes('http_error_404') ||
    /^404\b/.test(normalizedMessage) ||
    /\b404\s+not found\b/.test(normalizedMessage) ||
    /\b(?:http(?:\s+error|error)?\s*[:=]?\s*404|status(?:\s+code)?\s*[:=]?\s*404)\b/.test(
      normalizedMessage
    )
  )
}

export function isReleaseAssetsPublishingFailure(message: string): boolean {
  return message.toLowerCase().includes('latest release assets are still publishing')
}

export function isBenignCheckFailure(message: string): boolean {
  const normalizedMessage = message.toLowerCase()

  if (normalizedMessage.includes('net::err_failed')) {
    return true
  }

  // Half-published GitHub releases can fail checks without a client-side fault.
  return (
    isReleaseAssetsPublishingFailure(message) ||
    isGitHubReleaseTransitionFailure(normalizedMessage) ||
    normalizedMessage.includes('no published versions on github')
  )
}

export function createPrereleaseFallbackContext(primaryTag: string, fallbackTag: string) {
  return {
    primaryTag,
    fallbackTag,
    userInitiated: false,
    suppressedPrimaryPromiseFailureKey: null,
    suppressedPrimaryEventFailure: null,
    suppressedFallbackPromiseFailureKey: null,
    suppressedFallbackEventFailureKey: null,
    fallbackResultHandled: false,
    fallbackCheckingForUpdateSeen: false,
    retryLaunched: false
  }
}
