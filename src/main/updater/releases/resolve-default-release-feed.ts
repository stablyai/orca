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

type ReleaseSelection = ReturnType<typeof releaseSelectionPolicy>
type ReleaseTagsResult = Awaited<ReturnType<typeof fetchNewerReleaseTagsWithReadiness>>

type ResolveDefaultReleaseFeedParams = {
  currentVersion: string
  team: TeamUpdatePolicy | undefined
  variant?: UpdateCheckVariant
  includePrerelease: boolean
  memberChannel: ReleaseChannel | null
  ignoreDelay: boolean
  getUpdateDelayDays: (() => number) | null
  signal?: AbortSignal
  isStillActive?: () => boolean
  onPolicyResolved?: (policy: ReleaseSelection) => void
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

export function usesLatestStableFastPath(p: ReturnType<typeof releaseSelectionPolicy>): boolean {
  return !p.includePrerelease && p.delayDays === 0 && !p.minimumVersion && !p.isPerfCheck
}

async function probeLatestStableFastPath(
  params: ResolveDefaultReleaseFeedParams,
  policy: ReleaseSelection,
  probeTagReadiness: (tag: string, signal?: AbortSignal) => Promise<PlatformManifestStatus>,
  isCancelled: () => boolean
): Promise<
  | { resolved: ResolvedDefaultReleaseFeed }
  | { resolved?: undefined; notReadyTag?: string; daemonProtocolHeldTag?: string }
  | null
> {
  if (!usesLatestStableFastPath(policy)) {
    return null
  }
  const latest = await fetchLatestStableReleaseTag(params.currentVersion, undefined, {
    probeTagReadiness,
    ...(params.signal ? { signal: params.signal } : {})
  })
  if (isCancelled()) {
    return { resolved: { kind: 'cancelled' as const } }
  }
  if (!latest.tag || latest.daemonProtocolHeldTag) {
    return { notReadyTag: latest.notReadyTag, daemonProtocolHeldTag: latest.daemonProtocolHeldTag }
  }
  params.onDelayResolved?.(null)
  if (compareVersions(normalizeTagToVersion(latest.tag), params.currentVersion) <= 0) {
    return { resolved: { kind: 'not-available' as const, delayedUpdate: null } }
  }
  return {
    resolved: {
      kind: 'ready' as const,
      url: getReleaseDownloadUrl(latest.tag),
      tags: [latest.tag],
      includePrerelease: false,
      delayedUpdate: null,
      prereleaseFallback: null,
      lastGoodTag: null,
      source: 'newer' as const
    }
  }
}

function resolveFastPathMiss(
  miss: { notReadyTag?: string; daemonProtocolHeldTag?: string },
  releaseTagsResult: ReleaseTagsResult,
  delayedUpdate: DelayedUpdate | null
): ResolvedDefaultReleaseFeed {
  if (miss.notReadyTag) {
    throw new ReleaseFeedPreflightError(
      'release-not-ready',
      'default',
      'Latest release artifacts are not ready'
    )
  }
  if (miss.daemonProtocolHeldTag) {
    return {
      kind: 'not-available',
      delayedUpdate,
      daemonProtocolHeldTag: miss.daemonProtocolHeldTag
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

/** What the listed releases already decide; null leaves it to the latest stable release. */
function feedFromReleaseTags(
  releaseTagsResult: ReleaseTagsResult,
  { isPerfCheck, includePrerelease, delayDays, minimumVersion }: ReleaseSelection,
  currentVersion: string,
  delayedUpdate: DelayedUpdate | null
): ResolvedDefaultReleaseFeed | null {
  const newerTag = releaseTagsResult.tags[0] ?? null
  if (newerTag) {
    const fallbackTag = includePrerelease ? (releaseTagsResult.tags[1] ?? null) : null
    return {
      kind: 'ready',
      url: getReleaseDownloadUrl(newerTag),
      tags: releaseTagsResult.tags,
      includePrerelease,
      delayedUpdate,
      prereleaseFallback: fallbackTag
        ? createPrereleaseFallbackContext(newerTag, fallbackTag)
        : null,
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
      `[updater] release feed deferred: current=${currentVersion} includePrerelease=${includePrerelease}; newest release assets are not ready`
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
        `[updater] matching release not found: current=${currentVersion} includePrerelease=${includePrerelease}`
      )
      return { kind: 'not-available', delayedUpdate }
    }
    throw new Error(
      isPerfCheck
        ? 'Could not resolve perf update feed'
        : 'Could not resolve the required update feed'
    )
  }
  if (releaseTagsResult.releaseDelay?.heldRelease) {
    // Everything newer is still inside the delay; the stable fallback would offer it anyway.
    console.info(
      `[updater] release ${releaseTagsResult.releaseDelay.heldRelease.tag} held by ${delayDays}-day update delay`
    )
    return { kind: 'not-available', delayedUpdate }
  }
  return null
}

/** Offers the latest stable release unless the daemon protocol or the update delay holds it. */
function feedFromStableRelease(
  {
    tag: stableTag,
    daemonProtocolHeldTag
  }: Awaited<ReturnType<typeof fetchLatestStableReleaseTag>>,
  releaseDelay: ReleaseTagsResult['releaseDelay'],
  { includePrerelease, delayDays }: ReleaseSelection,
  delayedUpdate: DelayedUpdate | null
): ResolvedDefaultReleaseFeed {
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
  const probeManifestStatus = (tag: string, signal?: AbortSignal) => {
    let probe = readinessCache.get(tag)
    if (!probe) {
      probe = getPlatformManifestStatus(tag, signal)
      readinessCache.set(tag, probe)
    }
    return probe
  }

  const fastPath = await probeLatestStableFastPath(params, policy, probeManifestStatus, isCancelled)
  if (fastPath?.resolved) {
    return fastPath.resolved
  }
  const fastPathMiss = fastPath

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

  const fromTags = feedFromReleaseTags(
    releaseTagsResult,
    policy,
    params.currentVersion,
    delayedUpdate
  )
  if (fromTags) {
    return fromTags
  }

  if (fastPathMiss) {
    return resolveFastPathMiss(fastPathMiss, releaseTagsResult, delayedUpdate)
  }

  const stable = await fetchLatestStableReleaseTag(params.currentVersion, undefined, {
    probeTagReadiness: probeManifestStatus,
    ...(params.signal ? { signal: params.signal } : {})
  })
  if (isCancelled()) {
    return { kind: 'cancelled' }
  }
  return feedFromStableRelease(stable, releaseDelay, policy, delayedUpdate)
}
