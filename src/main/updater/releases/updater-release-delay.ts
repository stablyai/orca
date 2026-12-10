import type { ReleaseBuild } from '../../../shared/updater/release-channel'
import { compareVersions } from './updater-fallback'
import { listMainRepoReleaseBuildsUntil } from './updater-release-builds'
import { updateDelayDaysToMs } from '../../../shared/updater/update-delay'
import type { DelayedUpdate } from '../../../shared/updater/update-status-types'
import type { UpdaterCodedMessage } from '../../../shared/updater/updater-failure-copy'
import { UpdaterCodedError } from '../lifecycle/updater-coded-error'
import { AUTO_UPDATE_CHECK_INTERVAL_MS } from '../lifecycle/updater-state'

// Absorbs clock skew between this host and GitHub's feed timestamps.
const DELAYED_UPDATE_CLEAR_BUFFER_MS = 5 * 60 * 1000
// Releases past the feed don't change and newer ones come from Atom, so a list that settled the delay stays accurate.
const OLDER_RELEASES_TTL_MS = 6 * 60 * 60 * 1000
type OlderReleasesCacheEntry = {
  tags: DatedReleaseTag[]
  expiresAt: number
  exhaustive: boolean
  truncated: boolean
}
type OlderReleasesInFlightResult =
  | { kind: 'ok'; tags: DatedReleaseTag[]; exhaustive: boolean; truncated: boolean }
  | { kind: 'error'; codedFailure?: UpdaterCodedMessage }

export type OlderReleaseTagsResult = {
  tags: DatedReleaseTag[] | null
  truncated: boolean
  codedFailure?: UpdaterCodedMessage
}
const olderReleasesCache = new Map<string, OlderReleasesCacheEntry>()
const olderReleasesInFlight = new Map<string, Promise<OlderReleasesInFlightResult>>()

export type DatedReleaseTag = {
  tag: string
  version: string
  /** Server-side time: Atom `updated` (never earlier than publication), or REST `published_at` past the feed. */
  releasedAt: number | null
}

export type HeldRelease = DatedReleaseTag

export type ReleaseDelayResult = {
  /** Newest newer release still inside the delay window. */
  heldRelease: HeldRelease | null
  /** Whether a tag outside the probed candidates (stable fallback) has provably aged out. */
  isTagOldEnough: (tag: string) => boolean
  /** Whether the tag was present in the release list evaluated for this delay check. */
  hasTag?: (tag: string) => boolean
}

// Unknown dates fail closed: a delay exists to avoid unvetted releases.
export function isReleaseOldEnough(entry: DatedReleaseTag, cutoff: number): boolean {
  return entry.releasedAt !== null && entry.releasedAt <= cutoff
}

export function applyReleaseDelay(
  candidates: DatedReleaseTag[],
  allTags: DatedReleaseTag[],
  currentVersion: string,
  minReleaseAgeMs: number,
  now: number
): { eligible: DatedReleaseTag[]; releaseDelay: ReleaseDelayResult } {
  const cutoff = now - minReleaseAgeMs
  const isOldEnough = (entry: DatedReleaseTag): boolean => isReleaseOldEnough(entry, cutoff)
  const held = candidates.find(
    (entry) => compareVersions(entry.version, currentVersion) > 0 && !isOldEnough(entry)
  )
  return {
    eligible: candidates.filter(isOldEnough),
    releaseDelay: {
      heldRelease: held ?? null,
      isTagOldEnough: (tag) => {
        const entry = allTags.find((candidate) => candidate.tag === tag)
        return entry !== undefined && isOldEnough(entry)
      },
      hasTag: (tag) => allTags.some((candidate) => candidate.tag === tag)
    }
  }
}

export function toDelayedUpdate(
  heldRelease: HeldRelease | null | undefined,
  delayDays: number
): DelayedUpdate | null {
  if (!heldRelease || heldRelease.releasedAt === null) {
    return null
  }
  return {
    version: heldRelease.version,
    releasedAt: new Date(heldRelease.releasedAt).toISOString(),
    availableAt: new Date(heldRelease.releasedAt + updateDelayDaysToMs(delayDays)).toISOString(),
    delayDays
  }
}

export function mergeDatedReleaseTags(
  feedTags: DatedReleaseTag[],
  olderTags: DatedReleaseTag[]
): DatedReleaseTag[] {
  const byTag = new Map<string, DatedReleaseTag>()
  for (const entry of [...feedTags, ...olderTags]) {
    if (!byTag.has(entry.tag)) {
      byTag.set(entry.tag, entry)
    }
  }
  return [...byTag.values()].sort((left, right) => compareVersions(right.version, left.version))
}

/** Wake when a held release clears, unless the routine daily check comes first. */
export function getDelayedUpdateWakeDelayMs(
  delayedUpdate: DelayedUpdate,
  now: number
): number | null {
  const untilClearedMs = Date.parse(delayedUpdate.availableAt) - now
  if (untilClearedMs >= AUTO_UPDATE_CHECK_INTERVAL_MS) {
    return null
  }
  return Math.max(untilClearedMs, 0) + DELAYED_UPDATE_CLEAR_BUFFER_MS
}

function extractRateLimitFailure(error: unknown): UpdaterCodedMessage | undefined {
  return error instanceof UpdaterCodedError && error.coded.messageCode?.startsWith('rateLimited')
    ? error.coded
    : undefined
}

export async function fetchOlderReleaseTags(
  settlesDelay: (tags: DatedReleaseTag[]) => boolean,
  now: number,
  options: { platform?: NodeJS.Platform; requiredAsset?: string; signal?: AbortSignal } = {}
): Promise<DatedReleaseTag[] | null> {
  return (await fetchOlderReleaseTagsWithStatus(settlesDelay, now, options)).tags
}

export async function fetchOlderReleaseTagsWithStatus(
  settlesDelay: (tags: DatedReleaseTag[]) => boolean,
  now: number,
  options: {
    platform?: NodeJS.Platform
    requiredAsset?: string
    signal?: AbortSignal
    failOnHistoryError?: boolean
  } = {}
): Promise<OlderReleaseTagsResult> {
  if (options.signal?.aborted) {
    return { tags: null, truncated: false }
  }
  const targetPlatform = options.platform ?? process.platform
  const targetArch = targetPlatform === process.platform ? process.arch : undefined
  const cacheKey = `${targetPlatform}\0${targetArch ?? ''}\0${options.requiredAsset ?? ''}`
  const rejectTruncatedCache = options.failOnHistoryError === true
  for (;;) {
    const cached = olderReleasesCache.get(cacheKey)
    if (
      cached &&
      cached.expiresAt > now &&
      ((cached.exhaustive && (!rejectTruncatedCache || !cached.truncated)) ||
        settlesDelay(cached.tags))
    ) {
      return { tags: cached.tags, truncated: false }
    }
    const existing = olderReleasesInFlight.get(cacheKey)
    if (existing) {
      const shared = await raceWithAbort(existing, options.signal)
      if (options.signal?.aborted) {
        return { tags: null, truncated: false }
      }
      if (shared === null || shared.kind === 'error') {
        return {
          tags: null,
          truncated: false,
          ...(shared?.kind === 'error' && shared.codedFailure
            ? { codedFailure: shared.codedFailure }
            : {})
        }
      }
      if (shared.exhaustive || settlesDelay(shared.tags)) {
        return { tags: shared.tags, truncated: false }
      }
      if (shared.truncated) {
        return { tags: shared.tags, truncated: true }
      }
      // Loop back through cache/in-flight acquisition so deeper waiters coalesce into one walk.
      continue
    }
    const load = (async (): Promise<OlderReleasesInFlightResult> => {
      try {
        let truncated = false
        const builds = await listMainRepoReleaseBuildsUntil(
          (listed) => settlesDelay(listed.map(toDatedReleaseTag)),
          targetPlatform,
          targetArch,
          {
            requiredAsset: options.requiredAsset,
            onTruncated: () => {
              truncated = true
            }
          }
        )
        const tags = builds.map(toDatedReleaseTag)
        const settled = settlesDelay(tags)
        const exhaustive = !settled
        // Truncated walks stay marked so paired server checks (failOnHistoryError) never treat them as exhaustive.
        olderReleasesCache.set(cacheKey, {
          tags,
          expiresAt: now + OLDER_RELEASES_TTL_MS,
          exhaustive,
          truncated
        })
        return { kind: 'ok', tags, exhaustive: exhaustive && !truncated, truncated }
      } catch (error) {
        // Callers without failOnHistoryError fall back to Atom-only results; paired server checks surface the failure when no Atom target applies.
        return { kind: 'error', codedFailure: extractRateLimitFailure(error) }
      }
    })()
    olderReleasesInFlight.set(cacheKey, load)
    void load.finally(() => {
      if (olderReleasesInFlight.get(cacheKey) === load) {
        olderReleasesInFlight.delete(cacheKey)
      }
    })
    const result = await raceWithAbort(load, options.signal)
    if (options.signal?.aborted || result === null) {
      return { tags: null, truncated: false }
    }
    if (result.kind === 'error') {
      return {
        tags: null,
        truncated: false,
        ...(result.codedFailure ? { codedFailure: result.codedFailure } : {})
      }
    }
    return {
      tags: result.tags,
      truncated: result.truncated && !settlesDelay(result.tags)
    }
  }
}

function toDatedReleaseTag({ tag, version, publishedAt }: ReleaseBuild): DatedReleaseTag {
  const releasedAt = publishedAt ? Date.parse(publishedAt) : Number.NaN
  return { tag, version, releasedAt: Number.isNaN(releasedAt) ? null : releasedAt }
}

export function raceWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T | null> {
  if (!signal) {
    return promise
  }
  if (signal.aborted) {
    return Promise.resolve(null)
  }
  return new Promise<T | null>((resolve, reject) => {
    const onAbort = (): void => resolve(null)
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error) => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      }
    )
  })
}
