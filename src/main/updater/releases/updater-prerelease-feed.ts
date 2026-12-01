import { compareVersions, isPrereleaseVersion } from './updater-fallback'
import {
  fetchReleaseFeedTags,
  getPlatformManifestStatus,
  type PlatformManifestStatus
} from './updater-release-readiness'
import { PROTOCOL_VERSION } from '../../daemon/protocol/daemon-protocol-version'
import { isHeldForDaemonProtocol } from './updater-daemon-protocol-hold'

import {
  applyReleaseDelay,
  isReleaseOldEnough,
  mergeDatedReleaseTags,
  type DatedReleaseTag,
  type ReleaseDelayResult
} from './updater-release-delay'
import { listMainRepoReleaseBuildsUntil } from './updater-release-builds'
import type { ReleaseBuild } from '../../../shared/updater/release-channel'

const MAX_MANIFEST_PROBE_CANDIDATES = 6
// Releases past the feed don't change and newer ones come from Atom, so a list that settled the delay stays accurate.
const OLDER_RELEASES_TTL_MS = 6 * 60 * 60 * 1000
let olderReleasesCache: {
  tags: DatedReleaseTag[]
  expiresAt: number
  exhaustive: boolean
} | null = null

export function normalizeTagToVersion(tag: string): string {
  return tag.replace(/^v/i, '')
}

type ReleaseFeedTag = DatedReleaseTag

export function isPerfPrereleaseTag(tag: string): boolean {
  const version = normalizeTagToVersion(tag)
  const match = version.match(/^\d+\.\d+\.\d+-([0-9A-Za-z-.]+)(?:\+[0-9A-Za-z-.]+)?$/)
  const identifiers = match?.[1]?.split('.') ?? []
  return (
    identifiers.length === 3 &&
    identifiers[0] === 'rc' &&
    /^\d+$/.test(identifiers[1]) &&
    identifiers[2] === 'perf'
  )
}

// Concrete tags keep manifests and downloaded assets on the same release.
export type FetchNewerReleaseTagOptions = {
  includePrerelease?: boolean
  releaseFilter?: 'perf'
  /** User update delay: only releases public at least this long are offered. */
  minReleaseAgeMs?: number
  minimumVersion?: string
  now?: number
  /** Defaults to the running build's protocol; candidates below it are never offered. */
  runningDaemonProtocolVersion?: number
  /** Custom asset readiness probe (e.g. remote platform manifests or headless checksums). */
  probeManifestStatus?: (tag: string, signal?: AbortSignal) => Promise<PlatformManifestStatus>
  /** Target platform for REST history fallback when checking a paired server on another OS. */
  platform?: NodeJS.Platform
  /** Required asset name for REST history fallback (e.g. headless server checksums). */
  requiredAsset?: string
  /** Skip local daemon protocol hold when resolving a tag for a remote host. */
  skipDaemonProtocolHold?: boolean
  signal?: AbortSignal
}

type FetchNewerReleaseTagsBaseResult =
  | { tags: string[]; state: 'ready' }
  | { tags: string[]; state: 'no-newer'; daemonProtocolHeldTag?: string }
  | { tags: string[]; state: 'not-ready'; lastGoodTag?: string }
  | { tags: string[]; state: 'unavailable'; unavailableReason: 'feed' | 'manifest' }

export type FetchNewerReleaseTagsResult = FetchNewerReleaseTagsBaseResult & {
  releaseDelay?: ReleaseDelayResult
}

export async function fetchNewerReleaseTag(
  currentVersion: string,
  options: FetchNewerReleaseTagOptions = {}
): Promise<string | null> {
  return (await fetchNewerReleaseTags(currentVersion, 1, options))[0] ?? null
}

export async function fetchNewerReleaseTags(
  currentVersion: string,
  maxTags: number,
  options: FetchNewerReleaseTagOptions = {}
): Promise<string[]> {
  return (await fetchNewerReleaseTagsWithReadiness(currentVersion, maxTags, options)).tags
}

export async function fetchNewerReleaseTagsWithReadiness(
  currentVersion: string,
  maxTags: number,
  options: FetchNewerReleaseTagOptions = {}
): Promise<FetchNewerReleaseTagsResult> {
  const includePrerelease = options.includePrerelease ?? true
  const runningProtocol = options.runningDaemonProtocolVersion ?? PROTOCOL_VERSION
  const probeManifestStatus = options.probeManifestStatus ?? getPlatformManifestStatus
  const skipDaemonProtocolHold = options.skipDaemonProtocolHold === true
  const signal = options.signal
  if (maxTags <= 0) {
    return { tags: [], state: 'no-newer' }
  }
  const tags = await fetchReleaseFeedTags(signal)
  if (!tags || signal?.aborted) {
    return { tags: [], state: 'unavailable', unavailableReason: 'feed' }
  }

  const minimum = options.minimumVersion
  const candidates = (list: ReleaseFeedTag[]): ReleaseFeedTag[] => {
    const channel = selectChannelCandidates(list, includePrerelease, options.releaseFilter)
    return minimum
      ? channel.filter(({ version }) => compareVersions(version, minimum) >= 0)
      : channel
  }
  const resolveOptions = {
    runningProtocol,
    probeManifestStatus,
    skipDaemonProtocolHold,
    signal
  }
  const channelCandidates = candidates(tags)
  if (!options.minReleaseAgeMs || options.minReleaseAgeMs <= 0) {
    if (channelCandidates.length || !minimum) {
      return resolveNewerReleaseTags(channelCandidates, currentVersion, maxTags, resolveOptions)
    }
    const older = await fetchOlderReleaseTags(
      (list) => candidates(list).length > 0,
      options.now ?? Date.now(),
      options
    )
    return resolveNewerReleaseTags(
      candidates(mergeDatedReleaseTags(tags, older ?? [])),
      currentVersion,
      maxTags,
      resolveOptions
    )
  }
  const now = options.now ?? Date.now()
  const cutoff = now - options.minReleaseAgeMs
  // Newest-first lists settle the delay at an aged-out newer release or our own release; an older
  // line's recent maintenance release does not prove that history is complete.
  const settlesDelay = (list: ReleaseFeedTag[]): boolean =>
    list.some(({ version }) => compareVersions(version, currentVersion) === 0) ||
    candidates(list).some(
      (entry) =>
        isReleaseOldEnough(entry, cutoff) && compareVersions(entry.version, currentVersion) > 0
    ) ||
    (minimum !== undefined &&
      candidates(list).some(({ version }) => compareVersions(version, minimum) === 0))
  // Atom keeps only ~10 entries, so an aged-out release may predate it.
  // Judge REST pages through the merge so Atom's later `updated` time wins, as it does below.
  const olderTags = settlesDelay(tags)
    ? null
    : await fetchOlderReleaseTags(
        (older) => settlesDelay(mergeDatedReleaseTags(tags, older)),
        now,
        options
      )
  if (signal?.aborted) {
    return { tags: [], state: 'unavailable', unavailableReason: 'feed' }
  }
  const allTags = olderTags ? mergeDatedReleaseTags(tags, olderTags) : tags
  const allCandidates = candidates(allTags)
  const { eligible, releaseDelay } = applyReleaseDelay(
    allCandidates,
    allTags,
    currentVersion,
    options.minReleaseAgeMs,
    now
  )
  const bypassDelayForMinimum = minimum !== undefined && eligible.length === 0
  const result = await resolveNewerReleaseTags(
    bypassDelayForMinimum ? allCandidates.toReversed() : eligible,
    currentVersion,
    bypassDelayForMinimum ? 1 : maxTags,
    resolveOptions
  )
  return { ...result, releaseDelay }
}

// Perf builds require explicit opt-in, even when semver considers them newer.
function selectChannelCandidates(
  tags: ReleaseFeedTag[],
  includePrerelease: boolean,
  releaseFilter: FetchNewerReleaseTagOptions['releaseFilter']
): ReleaseFeedTag[] {
  if (releaseFilter === 'perf') {
    return tags.filter(({ tag }) => isPerfPrereleaseTag(tag))
  }
  return includePrerelease
    ? tags.filter(({ tag }) => !isPerfPrereleaseTag(tag))
    : tags.filter(({ version }) => !isPrereleaseVersion(version))
}

async function fetchOlderReleaseTags(
  settlesDelay: (tags: ReleaseFeedTag[]) => boolean,
  now: number,
  options: Pick<FetchNewerReleaseTagOptions, 'platform' | 'requiredAsset' | 'signal'> = {}
): Promise<ReleaseFeedTag[] | null> {
  if (options.signal?.aborted) {
    return null
  }
  const isDefaultTarget =
    (!options.platform || options.platform === process.platform) && !options.requiredAsset
  if (
    isDefaultTarget &&
    olderReleasesCache &&
    olderReleasesCache.expiresAt > now &&
    (olderReleasesCache.exhaustive || settlesDelay(olderReleasesCache.tags))
  ) {
    return olderReleasesCache.tags
  }
  try {
    const targetPlatform = options.platform ?? process.platform
    const builds = await listMainRepoReleaseBuildsUntil(
      (listed) => settlesDelay(listed.map(toDatedReleaseTag)),
      targetPlatform,
      targetPlatform === process.platform ? process.arch : undefined,
      { signal: options.signal, requiredAsset: options.requiredAsset }
    )
    if (options.signal?.aborted) {
      return null
    }
    const tags = builds.map(toDatedReleaseTag)
    if (isDefaultTarget) {
      // An unsettled list ran to the last page or the cap, so refetching within the TTL finds nothing more.
      olderReleasesCache = {
        tags,
        expiresAt: now + OLDER_RELEASES_TTL_MS,
        exhaustive: !settlesDelay(tags)
      }
    }
    return tags
  } catch {
    // Rate limits or outages keep the Atom-only result, which holds the update (fail closed).
    return null
  }
}

function toDatedReleaseTag({ tag, version, publishedAt }: ReleaseBuild): ReleaseFeedTag {
  const releasedAt = publishedAt ? Date.parse(publishedAt) : Number.NaN
  return { tag, version, releasedAt: Number.isNaN(releasedAt) ? null : releasedAt }
}

async function resolveNewerReleaseTags(
  candidates: ReleaseFeedTag[],
  currentVersion: string,
  maxTags: number,
  options: {
    runningProtocol: number
    probeManifestStatus: (tag: string, signal?: AbortSignal) => Promise<PlatformManifestStatus>
    skipDaemonProtocolHold: boolean
    signal?: AbortSignal
  }
): Promise<FetchNewerReleaseTagsBaseResult> {
  const { runningProtocol, probeManifestStatus, skipDaemonProtocolHold, signal } = options
  if (signal?.aborted) {
    return { tags: [], state: 'unavailable', unavailableReason: 'manifest' }
  }
  const newestNewerIndex = candidates.findIndex(
    ({ version }) => compareVersions(version, currentVersion) > 0
  )
  if (newestNewerIndex === -1) {
    return { tags: [], state: 'no-newer' }
  }

  // Bound probes when cancelled releases leave multiple entries without manifests.
  const probeCandidates = candidates.slice(
    newestNewerIndex,
    newestNewerIndex + MAX_MANIFEST_PROBE_CANDIDATES
  )
  const probed = await Promise.all(
    probeCandidates.map(async ({ tag, version }) => {
      const manifest = await probeManifestStatus(tag, signal)
      const held =
        !skipDaemonProtocolHold &&
        isHeldForDaemonProtocol(currentVersion, runningProtocol, version, manifest)
      return { tag, version, readiness: manifest.readiness, held }
    })
  )
  // Held releases are skipped outright so they never become the offer, fallback, or last-good feed.
  const manifestResults = probed.filter(({ held }) => !held)
  const daemonProtocolHeldTag = probed.find(({ held }) => held)?.tag
  if (
    daemonProtocolHeldTag &&
    !manifestResults.some(({ version }) => compareVersions(version, currentVersion) > 0)
  ) {
    return { tags: [], state: 'no-newer', daemonProtocolHeldTag }
  }

  const primaryIndex = manifestResults.findIndex(
    ({ readiness, version }) =>
      readiness === 'ready' && compareVersions(version, currentVersion) > 0
  )
  if (primaryIndex === -1) {
    if (manifestResults[0]?.readiness === 'unavailable') {
      return { tags: [], state: 'unavailable', unavailableReason: 'manifest' }
    }
    const lastGoodTag = manifestResults.find(({ readiness }) => readiness === 'ready')?.tag
    return lastGoodTag
      ? { tags: [], state: 'not-ready', lastGoodTag }
      : { tags: [], state: 'not-ready' }
  }

  if (primaryIndex > 0) {
    if (manifestResults[0]?.readiness === 'unavailable') {
      return { tags: [], state: 'unavailable', unavailableReason: 'manifest' }
    }
    return { tags: [], state: 'not-ready', lastGoodTag: manifestResults[primaryIndex].tag }
  }

  return {
    tags: manifestResults
      .slice(primaryIndex)
      .filter(({ readiness }) => readiness === 'ready')
      .slice(0, maxTags)
      .map(({ tag }) => tag),
    state: 'ready'
  }
}
