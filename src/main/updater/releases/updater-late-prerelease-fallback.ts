import { ReleaseFeedPreflightError } from '../lifecycle/updater-state'
import {
  consumeSuppressedPrereleaseFallbackEvent,
  createPrereleaseFallbackContext,
  type PrereleaseFallbackContext
} from './updater-fallback'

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

export function createNotReadyPreflightError(
  channel: 'default' | 'prerelease' | 'perf',
  invalidManifest: boolean | undefined,
  remoteCheck: boolean
): ReleaseFeedPreflightError {
  return new ReleaseFeedPreflightError(
    invalidManifest ? 'manifest-unavailable' : 'release-not-ready',
    channel,
    invalidManifest
      ? 'Unable to find latest version on GitHub'
      : 'Latest release artifacts are not ready',
    remoteCheck
  )
}

export function createLatestStablePreflightError(
  latestNotReady: boolean | undefined,
  isRemoteUnjoined: boolean
): ReleaseFeedPreflightError {
  const remoteNotReady = isRemoteUnjoined && Boolean(latestNotReady)
  return new ReleaseFeedPreflightError(
    remoteNotReady ? 'release-not-ready' : 'manifest-unavailable',
    'default',
    remoteNotReady
      ? 'Latest release artifacts are not ready'
      : 'Unable to resolve a ready stable release on GitHub',
    isRemoteUnjoined
  )
}
