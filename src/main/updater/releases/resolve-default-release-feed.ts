import { normalizeTagToVersion, type ReleaseChannel } from '#shared/updater/release-channel'
import { updateDelayDaysToMs } from '#shared/updater/update-delay'
import type { DelayedUpdate } from '#shared/updater/update-status-types'
import { ReleaseFeedPreflightError } from '../lifecycle/updater-state'
import type { UpdateCheckVariant } from '../lifecycle/updater-types'
import { compareVersions, createPrereleaseFallbackContext } from './updater-fallback'
import { fetchLatestStableReleaseTag } from './updater-latest-stable-release'
import { fetchNewerReleaseTagsWithReadiness } from './updater-prerelease-feed'
import { toDelayedUpdate } from './updater-release-delay'
import { releaseSelectionPolicy, type TeamUpdatePolicy } from './updater-release-policy'
import {
  getPlatformManifestStatus,
  getReleaseDownloadUrl,
  type PlatformManifestStatus
} from './updater-release-readiness'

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

type FastPathProbeResult =
  | { kind: 'resolved'; feed: ResolvedDefaultReleaseFeed }
  | { kind: 'fallthrough'; notReadyTag?: string; daemonProtocolHeldTag?: string }

async function probeLatestStableFastPath(
  params: ResolveDefaultReleaseFeedParams,
  probeTagReadiness: (tag: string, signal?: AbortSignal) => Promise<PlatformManifestStatus>,
  isCancelled: () => boolean
): Promise<FastPathProbeResult> {
  const latest = await fetchLatestStableReleaseTag(params.currentVersion, undefined, {
    probeTagReadiness,
    ...(params.signal ? { signal: params.signal } : {})
  })
  if (isCancelled()) {
    return { kind: 'resolved', feed: { kind: 'cancelled' } }
  }
  if (latest.daemonProtocolHeldTag) {
    // Fall through to releases.atom so a compatible intermediate release can still be offered.
    return { kind: 'fallthrough', daemonProtocolHeldTag: latest.daemonProtocolHeldTag }
  }
  if (!latest.tag) {
    return { kind: 'fallthrough', notReadyTag: latest.notReadyTag }
  }
  params.onDelayResolved?.(null)
  if (compareVersions(normalizeTagToVersion(latest.tag), params.currentVersion) <= 0) {
    return { kind: 'resolved', feed: { kind: 'not-available', delayedUpdate: null } }
  }
  return {
    kind: 'resolved',
    feed: {
      kind: 'ready',
      url: getReleaseDownloadUrl(latest.tag),
      tags: [latest.tag],
      includePrerelease: false,
      delayedUpdate: null,
      prereleaseFallback: null,
      lastGoodTag: null,
      source: 'newer'
    }
  }
}

function resolveAfterFastPathMiss(
  fastPathNotReadyTag: string | undefined,
  fastPathDaemonProtocolHeldTag: string | undefined,
  releaseTagsResult: Awaited<ReturnType<typeof fetchNewerReleaseTagsWithReadiness>>,
  delayedUpdate: DelayedUpdate | null
): ResolvedDefaultReleaseFeed {
  if (fastPathNotReadyTag) {
    throw new ReleaseFeedPreflightError(
      'release-not-ready',
      'default',
      'Latest release artifacts are not ready'
    )
  }
  if (fastPathDaemonProtocolHeldTag) {
    return {
      kind: 'not-available',
      delayedUpdate,
      daemonProtocolHeldTag: fastPathDaemonProtocolHeldTag
    }
  }
  if (releaseTagsResult.state === 'no-newer' && releaseTagsResult.hadChannelCandidates) {
    return { kind: 'not-available', delayedUpdate }
  }
  throw new ReleaseFeedPreflightError(
    'manifest-unavailable',
    'default',
    'Unable to resolve a ready stable release on GitHub'
  )
}

function canUseLatestStableFastPath(policy: ReturnType<typeof releaseSelectionPolicy>): boolean {
  return (
    !policy.includePrerelease &&
    policy.delayDays === 0 &&
    !policy.minimumVersion &&
    !policy.isPerfCheck
  )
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

  // Single-resolution cache so fast-path fallthrough never re-probes the same tag in releases.atom.
  const readinessCache = new Map<string, Promise<PlatformManifestStatus>>()
  const probeManifestStatus = (
    tag: string,
    signal?: AbortSignal
  ): Promise<PlatformManifestStatus> => {
    const cached = readinessCache.get(tag)
    if (cached) {
      return cached
    }
    const probe = getPlatformManifestStatus(tag, signal)
    readinessCache.set(tag, probe)
    return probe
  }

  const tryLatestFastPath = canUseLatestStableFastPath(policy)
  let fastPathNotReadyTag: string | undefined
  let fastPathDaemonProtocolHeldTag: string | undefined
  if (tryLatestFastPath) {
    const fastPath = await probeLatestStableFastPath(params, probeManifestStatus, isCancelled)
    if (fastPath.kind === 'resolved') {
      return fastPath.feed
    }
    fastPathNotReadyTag = fastPath.notReadyTag
    fastPathDaemonProtocolHeldTag = fastPath.daemonProtocolHeldTag
  }

  const now = Date.now()
  const releaseTagsResult = await fetchNewerReleaseTagsWithReadiness(
    params.currentVersion,
    includePrerelease ? 2 : 1,
    {
      includePrerelease,
      probeManifestStatus,
      ...(isPerfCheck ? { releaseFilter: 'perf' as const } : {}),
      ...(minimumVersion ? { minimumVersion } : {}),
      ...(delayDays > 0 ? { minReleaseAgeMs: updateDelayDaysToMs(delayDays), now } : {}),
      ...(params.signal ? { signal: params.signal } : {})
    }
  )
  if (isCancelled()) {
    return { kind: 'cancelled' }
  }

  const releaseDelay = releaseTagsResult.releaseDelay
  const delayedUpdate = toDelayedUpdate(releaseDelay?.heldRelease, delayDays)
  params.onDelayResolved?.(delayedUpdate)
  if (delayDays > 0 && !releaseDelay) {
    throw new ReleaseFeedPreflightError('manifest-unavailable', variant, 'Unknown release age')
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
      'Unable to find latest version on GitHub'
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

  if (tryLatestFastPath) {
    return resolveAfterFastPathMiss(
      fastPathNotReadyTag,
      fastPathDaemonProtocolHeldTag,
      releaseTagsResult,
      delayedUpdate
    )
  }

  const { tag: stableTag, daemonProtocolHeldTag } = await fetchLatestStableReleaseTag(
    params.currentVersion,
    undefined,
    {
      probeTagReadiness: probeManifestStatus,
      ...(params.signal ? { signal: params.signal } : {})
    }
  )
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
      'Unable to resolve a ready stable release on GitHub'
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
