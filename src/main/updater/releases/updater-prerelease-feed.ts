import { compareVersions, isPrereleaseVersion } from './updater-fallback'
import { fetchReleaseFeedTags } from './updater-release-feed-fetch'
import { getPlatformManifestStatus, type PlatformManifestStatus } from './updater-release-readiness'
import { PROTOCOL_VERSION } from '../../daemon/protocol/daemon-protocol-version'
import { isHeldForDaemonProtocol } from './updater-daemon-protocol-hold'

import type { UpdaterCodedMessage } from '#shared/updater/updater-failure-copy'
import {
  applyReleaseDelay,
  fetchOlderReleaseTagsWithStatus,
  isReleaseOldEnough,
  mergeDatedReleaseTags,
  type DatedReleaseTag,
  type ReleaseDelayResult
} from './updater-release-delay'

const MAX_MANIFEST_PROBE_CANDIDATES = 6
// Well above a release cut's build and publish time. Atom <updated> follows release activity,
// so a tag that is still unpublished after this long was abandoned.
const ABANDONED_RELEASE_AGE_MS = 24 * 60 * 60 * 1000
// Remote-server checks answer a phone's relayed call, which times out at 30 s.
export const REMOTE_SERVER_FEED_WAIT_MS = 15_000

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
  /** Surface REST history failures as unavailable instead of falling back to Atom-only results. */
  failOnHistoryError?: boolean
  /** Stop waiting for the feed after this long; the shared download keeps running. */
  feedWaitMs?: number
  signal?: AbortSignal
}

type FetchNewerReleaseTagsBaseResult =
  | { tags: string[]; state: 'ready' }
  | {
      tags: string[]
      state: 'no-newer'
      daemonProtocolHeldTag?: string
      hadChannelCandidates?: boolean
    }
  | { tags: string[]; state: 'not-ready'; lastGoodTag?: string }
  | {
      tags: string[]
      state: 'unavailable'
      unavailableReason: 'feed' | 'manifest'
      codedFailure?: UpdaterCodedMessage
    }

export type FetchNewerReleaseTagsResult = FetchNewerReleaseTagsBaseResult & {
  releaseDelay?: ReleaseDelayResult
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
  const now = options.now ?? Date.now()
  if (maxTags <= 0) {
    return { tags: [], state: 'no-newer' }
  }
  const feedSignals = [
    ...(signal ? [signal] : []),
    ...(options.feedWaitMs ? [AbortSignal.timeout(options.feedWaitMs)] : [])
  ]
  const tags = await fetchReleaseFeedTags(AbortSignal.any(feedSignals))
  if (!tags || signal?.aborted) {
    return feedUnavailable()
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
    now,
    signal
  }
  const channelCandidates = candidates(tags)
  if (!options.minReleaseAgeMs || options.minReleaseAgeMs <= 0) {
    if (channelCandidates.length || !minimum) {
      return resolveNewerReleaseTags(channelCandidates, currentVersion, maxTags, resolveOptions)
    }
    const older = await fetchOlderReleaseTagsWithStatus(
      (list) => candidates(list).length > 0,
      now,
      options
    )
    if (signal?.aborted || (older.tags === null && options.failOnHistoryError)) {
      return feedUnavailable(older.codedFailure)
    }
    return resolveNewerReleaseTags(
      candidates(mergeDatedReleaseTags(tags, older.tags ?? [])),
      currentVersion,
      maxTags,
      resolveOptions
    )
  }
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
  const needsOlderTags = !settlesDelay(tags)
  const olderResult = needsOlderTags
    ? await fetchOlderReleaseTagsWithStatus(
        (older) => settlesDelay(mergeDatedReleaseTags(tags, older)),
        now,
        options
      )
    : null
  if (signal?.aborted) {
    return feedUnavailable()
  }
  const olderTags = olderResult?.tags ?? null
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
  const historyFailed = needsOlderTags && (olderResult === null || olderResult.tags === null)
  const hasUsableTarget = offersNewerTag(result, currentVersion)
  if (historyFailed && options.failOnHistoryError && !hasUsableTarget) {
    return feedUnavailable(olderResult?.codedFailure)
  }
  return { ...result, releaseDelay }
}

function feedUnavailable(codedFailure?: UpdaterCodedMessage): FetchNewerReleaseTagsResult {
  return {
    tags: [],
    state: 'unavailable',
    unavailableReason: 'feed',
    ...(codedFailure ? { codedFailure } : {})
  }
}

function offersNewerTag(result: FetchNewerReleaseTagsBaseResult, currentVersion: string): boolean {
  return (
    result.tags.length > 0 ||
    (result.state === 'not-ready' &&
      result.lastGoodTag !== undefined &&
      compareVersions(normalizeTagToVersion(result.lastGoodTag), currentVersion) > 0)
  )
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

async function resolveNewerReleaseTags(
  candidates: ReleaseFeedTag[],
  currentVersion: string,
  maxTags: number,
  options: {
    runningProtocol: number
    probeManifestStatus: (tag: string, signal?: AbortSignal) => Promise<PlatformManifestStatus>
    skipDaemonProtocolHold: boolean
    now: number
    signal?: AbortSignal
  }
): Promise<FetchNewerReleaseTagsBaseResult> {
  const { runningProtocol, probeManifestStatus, skipDaemonProtocolHold, now, signal } = options
  if (signal?.aborted) {
    return { tags: [], state: 'unavailable', unavailableReason: 'manifest' }
  }
  const newestNewerIndex = candidates.findIndex(
    ({ version }) => compareVersions(version, currentVersion) > 0
  )
  if (newestNewerIndex === -1) {
    return { tags: [], state: 'no-newer', hadChannelCandidates: candidates.length > 0 }
  }

  // Bound probes when cancelled releases leave multiple entries without manifests.
  const probeCandidates = candidates.slice(
    newestNewerIndex,
    newestNewerIndex + MAX_MANIFEST_PROBE_CANDIDATES
  )
  const probed = await Promise.all(
    probeCandidates.map(async ({ tag, version, releasedAt }) => {
      const manifest = await probeManifestStatus(tag, signal)
      const held =
        !skipDaemonProtocolHold &&
        isHeldForDaemonProtocol(currentVersion, runningProtocol, version, manifest)
      const abandoned =
        manifest.readiness === 'not-ready' &&
        releasedAt !== null &&
        now - releasedAt >= ABANDONED_RELEASE_AGE_MS
      return { tag, version, readiness: manifest.readiness, held, abandoned }
    })
  )
  return offerFromProbedReleases(probed, currentVersion, maxTags)
}

type ProbedRelease = {
  tag: string
  version: string
  readiness: PlatformManifestStatus['readiness']
  held: boolean
  abandoned: boolean
}

/** Newest first: which probed releases to offer, or why an update has to wait. */
function offerFromProbedReleases(
  probed: ProbedRelease[],
  currentVersion: string,
  maxTags: number
): FetchNewerReleaseTagsBaseResult {
  // Held and abandoned releases are skipped outright so they never become the offer, fallback, or
  // last-good feed, and never make a client wait.
  const manifestResults = probed.filter(({ held, abandoned }) => !held && !abandoned)
  const daemonProtocolHeldTag = probed.find(({ held }) => held)?.tag
  if (!manifestResults.some(({ version }) => compareVersions(version, currentVersion) > 0)) {
    return {
      tags: [],
      state: 'no-newer',
      ...(daemonProtocolHeldTag ? { daemonProtocolHeldTag } : { hadChannelCandidates: true })
    }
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
