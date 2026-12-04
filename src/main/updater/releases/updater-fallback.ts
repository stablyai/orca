import { parse } from 'semver'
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
    normalizedMessage.includes('latest-mac.yml') ||
    normalizedMessage.includes('latest-linux.yml') ||
    normalizedMessage.includes('latest-linux-arm64.yml') ||
    normalizedMessage.includes('no published versions on github')
  )
}

const HTTP_STATUS_CODE_PATTERN =
  /(?:^[ \t]*|\b(?:httperror:\s*|http(?:\/[\d.]+)?\s+|status(?:\s+code)?\s*(?:=|:)?\s*))(\d{3})\b/im
const BARE_404_NOT_FOUND_PATTERN = /(?:^|[\s:(=])404\s+not\s+found\b/i

function hasHttp404Status(normalizedMessage: string, sourceError?: unknown): boolean {
  if (typeof sourceError === 'object' && sourceError !== null && 'statusCode' in sourceError) {
    if (typeof sourceError.statusCode === 'number') {
      return sourceError.statusCode === 404
    }
  }
  const headerBlock = normalizedMessage.split(/\r?\n(?:headers|data):/, 1)[0] ?? ''
  const statusMatch = headerBlock.match(HTTP_STATUS_CODE_PATTERN)
  return statusMatch ? statusMatch[1] === '404' : BARE_404_NOT_FOUND_PATTERN.test(headerBlock)
}

export function isMissingUpdateManifestFailure(message: string, sourceError?: unknown): boolean {
  const normalizedMessage = message.toLowerCase()
  return (
    hasHttp404Status(normalizedMessage, sourceError) &&
    (normalizedMessage.includes('cannot find channel') ||
      normalizedMessage.includes('latest.yml') ||
      normalizedMessage.includes('latest-arm64.yml') ||
      normalizedMessage.includes('latest-mac.yml') ||
      normalizedMessage.includes('latest-linux.yml') ||
      normalizedMessage.includes('latest-linux-arm64.yml'))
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

export type PrereleaseFallbackContext = {
  primaryTag: string
  fallbackTag: string
  userInitiated: boolean
  suppressedPrimaryPromiseFailureKey: string | null
  suppressedPrimaryEventFailure: { failureKey: string; error: unknown } | null
  suppressedFallbackPromiseFailureKey: string | null
  suppressedFallbackEventFailureKey: string | null
  fallbackResultHandled: boolean
  fallbackCheckingForUpdateSeen: boolean
  retryLaunched: boolean
}

export function createPrereleaseFallbackContext(
  primaryTag: string,
  fallbackTag: string
): PrereleaseFallbackContext {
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

export function isPrereleaseFallbackSettled(fb: PrereleaseFallbackContext | null): boolean {
  return Boolean(
    fb?.fallbackResultHandled &&
    !fb.suppressedPrimaryPromiseFailureKey &&
    !fb.suppressedPrimaryEventFailure &&
    !fb.suppressedFallbackPromiseFailureKey &&
    !fb.suppressedFallbackEventFailureKey
  )
}

export function consumeSuppressedPrereleaseFallbackEvent(
  fb: PrereleaseFallbackContext,
  failureKey: string,
  error: unknown
): boolean {
  const primary = fb.suppressedPrimaryEventFailure
  if (
    primary?.failureKey === failureKey &&
    (primary.error === error || !fb.fallbackCheckingForUpdateSeen)
  ) {
    // After fallback starts, identical messages may be its own errors; message matching alone is unsafe.
    fb.suppressedPrimaryEventFailure = null
    return true
  }
  if (fb.suppressedFallbackEventFailureKey === failureKey) {
    fb.suppressedFallbackEventFailureKey = null
    return true
  }
  return false
}

type PrereleaseFallbackFailure = {
  userInitiated: boolean | undefined
  source: 'event' | 'promise' | 'fallback-promise'
  failureKey: string
  sourceError: unknown
}

function consumeSuppressedPrimaryPrereleaseFailure(
  fb: PrereleaseFallbackContext,
  { source, failureKey, sourceError }: PrereleaseFallbackFailure
): void {
  if (source === 'promise' && fb.suppressedPrimaryPromiseFailureKey === failureKey) {
    fb.suppressedPrimaryPromiseFailureKey = null
  } else if (source === 'event') {
    consumeSuppressedPrereleaseFallbackEvent(fb, failureKey, sourceError)
  }
}

export function getPublishingWindowCandidateTags(result: {
  tags: string[]
  publishingWindowCandidateTags?: string[]
}): string[] {
  return result.publishingWindowCandidateTags ?? []
}

function armPrereleaseFallbackRetry(
  fb: PrereleaseFallbackContext,
  { userInitiated, source, failureKey, sourceError }: PrereleaseFallbackFailure
): PrereleaseFallbackContext {
  fb.retryLaunched = true
  fb.userInitiated = Boolean(userInitiated)
  fb.suppressedPrimaryPromiseFailureKey = source === 'event' ? failureKey : null
  fb.suppressedPrimaryEventFailure =
    source === 'promise' ? { failureKey, error: sourceError } : null
  fb.fallbackCheckingForUpdateSeen = false
  return fb
}

export function appendApprovedFallbackTag(tags: string[], fallbackTag: string | null): string[] {
  return fallbackTag && !tags.includes(fallbackTag) ? [...tags, fallbackTag] : tags
}

export async function resolveLatePrereleaseFallback(
  activeContext: {
    localJoined?: boolean
    prereleaseFallback?: {
      primaryTag: string
      candidateTags: string[]
      readyTagPromise?: Promise<string | null>
    }
  } | null,
  getPending: () => PrereleaseFallbackContext | null,
  setPending: (fb: PrereleaseFallbackContext | null) => void,
  clearPendingIfSettled: () => void,
  clearSilentSettleTimer: () => void,
  probeFirstReady: (candidates: readonly string[]) => Promise<string | null>,
  isStillActive: () => boolean,
  failure: PrereleaseFallbackFailure
): Promise<'handled' | 'none' | PrereleaseFallbackContext> {
  const late = !getPending() && activeContext?.localJoined ? activeContext.prereleaseFallback : null
  if (!late) {
    const existing = getPending()
    if (!existing || existing.retryLaunched) {
      return 'none'
    }
    clearSilentSettleTimer()
    return armPrereleaseFallbackRetry(existing, failure)
  }
  clearSilentSettleTimer()
  late.readyTagPromise ??= probeFirstReady(late.candidateTags)
  const readyTag = await late.readyTagPromise
  if (activeContext?.prereleaseFallback === late) {
    activeContext.prereleaseFallback = undefined
  }
  if (!isStillActive()) {
    return 'handled'
  }
  const existing = getPending()
  if (existing?.retryLaunched) {
    consumeSuppressedPrimaryPrereleaseFailure(existing, failure)
    clearPendingIfSettled()
    return 'handled'
  }
  if (!readyTag) {
    setPending(null)
    return 'none'
  }
  // Arm synchronously before returning so a sibling continuation sees retryLaunched=true on the next microtask.
  const created = armPrereleaseFallbackRetry(
    createPrereleaseFallbackContext(late.primaryTag, readyTag),
    failure
  )
  setPending(created)
  return created
}

export function getLatestStablePreflightErrorSpec(
  latestNotReady: boolean | undefined,
  isRemoteUnjoined: boolean
): { reason: 'release-not-ready' | 'manifest-unavailable'; message: string; remoteCheck: boolean } {
  const remoteNotReady = isRemoteUnjoined && Boolean(latestNotReady)
  return {
    reason: remoteNotReady ? 'release-not-ready' : 'manifest-unavailable',
    message: remoteNotReady
      ? 'Latest release artifacts are not ready'
      : 'Unable to resolve a ready stable release on GitHub',
    remoteCheck: isRemoteUnjoined
  }
}
