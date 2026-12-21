import type { ReleaseChannel } from '../../../shared/updater/release-channel'
import { updateDelayDaysToMs } from '../../../shared/updater/update-delay'
import type { DelayedUpdate } from '../../../shared/updater/update-status-types'
import { ReleaseFeedPreflightError } from '../lifecycle/updater-state'
import type { UpdateCheckVariant } from '../lifecycle/updater-types'
import { createPrereleaseFallbackContext } from './updater-fallback'
import { fetchLatestStableReleaseTag } from './updater-latest-stable-release'
import { fetchNewerReleaseTagsWithReadiness } from './updater-prerelease-feed'
import { toDelayedUpdate } from './updater-release-delay'
import { releaseSelectionPolicy, type TeamUpdatePolicy } from './updater-release-policy'
import { getReleaseDownloadUrl } from './updater-release-readiness'

export type ResolveDefaultReleaseFeedParams = {
  currentVersion: string
  team: TeamUpdatePolicy | undefined
  variant?: UpdateCheckVariant
  includePrerelease: boolean
  memberChannel: ReleaseChannel | null
  ignoreDelay: boolean
  getUpdateDelayDays: (() => number) | null
  signal?: AbortSignal
  isStillActive?: () => boolean
  onPolicyResolved?: (policy: ReturnType<typeof releaseSelectionPolicy>) => void
  onDelayResolved?: (delayedUpdate: DelayedUpdate | null) => void
}

export type ResolvedDefaultReleaseFeed =
  | { kind: 'cancelled' }
  | {
      kind: 'ready'
      url: string
      tags: string[]
      includePrerelease: boolean
      delayedUpdate: DelayedUpdate | null
      prereleaseFallback: ReturnType<typeof createPrereleaseFallbackContext> | null
      lastGoodTag: string | null
      source: 'newer' | 'last-good' | 'stable-fallback'
    }
  | {
      kind: 'not-available'
      delayedUpdate: DelayedUpdate | null
      daemonProtocolHeldTag?: string
    }

export async function resolveDefaultReleaseFeed(
  params: ResolveDefaultReleaseFeedParams
): Promise<ResolvedDefaultReleaseFeed> {
  const variant = params.variant ?? 'default'
  const policy = releaseSelectionPolicy({
    team: params.team,
    variant,
    version: params.currentVersion,
    includePrerelease: params.includePrerelease,
    memberChannel: params.memberChannel,
    ignoreDelay: params.ignoreDelay,
    getUpdateDelayDays: params.getUpdateDelayDays
  })
  params.onPolicyResolved?.(policy)
  const { isPerfCheck, includePrerelease, delayDays, minimumVersion } = policy
  const isCancelled = (): boolean =>
    Boolean(params.signal?.aborted) || (params.isStillActive ? !params.isStillActive() : false)
  if (isCancelled()) {
    return { kind: 'cancelled' }
  }

  const now = Date.now()
  const releaseTagsResult = await fetchNewerReleaseTagsWithReadiness(
    params.currentVersion,
    includePrerelease ? 2 : 1,
    {
      includePrerelease,
      ...(isPerfCheck ? { releaseFilter: 'perf' as const } : {}),
      ...(minimumVersion ? { minimumVersion } : {}),
      ...(delayDays > 0 ? { minReleaseAgeMs: updateDelayDaysToMs(delayDays), now } : {}),
      ...(params.signal ? { signal: params.signal } : {})
    }
  )
  if (isCancelled()) {
    return { kind: 'cancelled' }
  }

  const feedDetail =
    releaseTagsResult.state === 'unavailable' ? releaseTagsResult.detail : undefined
  const releaseDelay = releaseTagsResult.releaseDelay
  const delayedUpdate = toDelayedUpdate(releaseDelay?.heldRelease, delayDays)
  params.onDelayResolved?.(delayedUpdate)
  if (delayDays > 0 && !releaseDelay) {
    throw new ReleaseFeedPreflightError(
      'manifest-unavailable',
      variant,
      'Unknown release age',
      feedDetail
    )
  }

  const newerTag = releaseTagsResult.tags[0] ?? null
  const fallbackTag = includePrerelease ? (releaseTagsResult.tags[1] ?? null) : null
  const prereleaseFallback =
    includePrerelease && newerTag && fallbackTag
      ? createPrereleaseFallbackContext(newerTag, fallbackTag)
      : null

  if (newerTag) {
    return {
      kind: 'ready',
      url: getReleaseDownloadUrl(newerTag),
      tags: releaseTagsResult.tags,
      includePrerelease,
      delayedUpdate,
      prereleaseFallback,
      lastGoodTag: null,
      source: 'newer'
    }
  }
  if (releaseTagsResult.state === 'not-ready') {
    if (releaseTagsResult.lastGoodTag) {
      return {
        kind: 'ready',
        url: getReleaseDownloadUrl(releaseTagsResult.lastGoodTag),
        tags: [releaseTagsResult.lastGoodTag],
        includePrerelease,
        delayedUpdate,
        prereleaseFallback: null,
        lastGoodTag: releaseTagsResult.lastGoodTag,
        source: 'last-good'
      }
    }
    console.info(
      `[updater] release feed deferred: current=${params.currentVersion} includePrerelease=${includePrerelease}; newest release assets are not ready`
    )
    throw new ReleaseFeedPreflightError(
      'release-not-ready',
      isPerfCheck ? 'perf' : includePrerelease ? 'prerelease' : 'default',
      'Latest release artifacts are not ready'
    )
  }
  if (releaseTagsResult.state === 'no-newer' && releaseTagsResult.daemonProtocolHeldTag) {
    // The stable fallback would pin the same older-protocol release.
    return {
      kind: 'not-available',
      delayedUpdate,
      daemonProtocolHeldTag: releaseTagsResult.daemonProtocolHeldTag
    }
  }
  if (
    releaseTagsResult.state === 'unavailable' &&
    releaseTagsResult.unavailableReason === 'manifest' &&
    !includePrerelease
  ) {
    throw new ReleaseFeedPreflightError(
      'manifest-unavailable',
      'default',
      'Unable to find latest version on GitHub',
      feedDetail
    )
  }
  if (isPerfCheck || minimumVersion) {
    if (releaseTagsResult.state === 'no-newer') {
      console.info(
        `[updater] matching release not found: current=${params.currentVersion} includePrerelease=${includePrerelease}`
      )
      return { kind: 'not-available', delayedUpdate }
    }
    throw new Error(
      isPerfCheck
        ? 'Could not resolve perf update feed'
        : 'Could not resolve the required update feed'
    )
  }
  if (releaseDelay?.heldRelease) {
    // Everything newer is still inside the delay; the stable fallback would offer it anyway.
    console.info(
      `[updater] release ${releaseDelay.heldRelease.tag} held by ${delayDays}-day update delay`
    )
    return { kind: 'not-available', delayedUpdate }
  }

  const stableResult = params.signal
    ? await fetchLatestStableReleaseTag(params.currentVersion, undefined, { signal: params.signal })
    : await fetchLatestStableReleaseTag(params.currentVersion)
  const { tag: stableTag, daemonProtocolHeldTag } = stableResult
  if (isCancelled()) {
    return { kind: 'cancelled' }
  }
  if (daemonProtocolHeldTag) {
    return { kind: 'not-available', delayedUpdate, daemonProtocolHeldTag }
  }
  if (stableTag && releaseDelay && !releaseDelay.isTagOldEnough(stableTag)) {
    console.info(`[updater] stable fallback ${stableTag} held by ${delayDays}-day update delay`)
    return { kind: 'not-available', delayedUpdate }
  }
  if (!stableTag) {
    throw new ReleaseFeedPreflightError(
      'manifest-unavailable',
      'default',
      'Unable to resolve a ready stable release on GitHub',
      stableResult.detail ?? feedDetail
    )
  }
  return {
    kind: 'ready',
    url: getReleaseDownloadUrl(stableTag),
    tags: [stableTag],
    includePrerelease,
    delayedUpdate,
    prereleaseFallback: null,
    lastGoodTag: null,
    source: 'stable-fallback'
  }
}
