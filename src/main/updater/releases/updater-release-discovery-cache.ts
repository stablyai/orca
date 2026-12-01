import type { DatedReleaseTag } from './updater-release-delay'

const ATOM_FEED_TTL_MS = 10_000
const LATEST_STABLE_TTL_MS = 10_000
const ASSET_READINESS_TTL_MS = 30_000
const MAX_ASSET_READINESS_ENTRIES = 256
const OLDER_RELEASES_TTL_MS = 6 * 60 * 60 * 1000

export type CachedAssetReadiness = 'ready' | 'not-ready' | 'unavailable'

type OlderReleasesEntry = {
  tags: DatedReleaseTag[]
  expiresAt: number
  exhaustive: boolean
}

let atomFeedCache: { tags: DatedReleaseTag[]; expiresAt: number } | null = null
let inFlightAtomFeed: Promise<DatedReleaseTag[] | null> | null = null

let latestStableCache: { tag: string; expiresAt: number } | null = null
let inFlightLatestStable: Promise<string | null> | null = null

const assetReadinessCache = new Map<
  string,
  { readiness: CachedAssetReadiness; expiresAt: number }
>()
const inFlightAssetReadiness = new Map<string, Promise<CachedAssetReadiness>>()

const olderReleasesCache = new Map<string, OlderReleasesEntry>()
const inFlightOlderReleases = new Map<string, Promise<DatedReleaseTag[] | null>>()

export function loadSharedAtomFeed(
  loader: () => Promise<DatedReleaseTag[] | null>,
  now = Date.now()
): Promise<DatedReleaseTag[] | null> {
  if (atomFeedCache && atomFeedCache.expiresAt > now) {
    return Promise.resolve(atomFeedCache.tags)
  }
  if (inFlightAtomFeed) {
    return inFlightAtomFeed
  }
  const pending = loader()
    .then((tags) => {
      if (tags) {
        atomFeedCache = { tags, expiresAt: Date.now() + ATOM_FEED_TTL_MS }
      }
      return tags
    })
    .finally(() => {
      if (inFlightAtomFeed === pending) {
        inFlightAtomFeed = null
      }
    })
  inFlightAtomFeed = pending
  return pending
}

export function loadSharedLatestStableTag(
  loader: () => Promise<string | null>,
  now = Date.now()
): Promise<string | null> {
  if (latestStableCache && latestStableCache.expiresAt > now) {
    return Promise.resolve(latestStableCache.tag)
  }
  if (inFlightLatestStable) {
    return inFlightLatestStable
  }
  const pending = loader()
    .then((tag) => {
      if (tag) {
        latestStableCache = { tag, expiresAt: Date.now() + LATEST_STABLE_TTL_MS }
      }
      return tag
    })
    .finally(() => {
      if (inFlightLatestStable === pending) {
        inFlightLatestStable = null
      }
    })
  inFlightLatestStable = pending
  return pending
}

function pruneAssetReadinessCache(now: number): void {
  if (assetReadinessCache.size < MAX_ASSET_READINESS_ENTRIES) {
    return
  }
  for (const [key, entry] of assetReadinessCache) {
    if (entry.expiresAt <= now) {
      assetReadinessCache.delete(key)
    }
  }
  while (assetReadinessCache.size >= MAX_ASSET_READINESS_ENTRIES) {
    const oldest = assetReadinessCache.keys().next().value
    if (oldest === undefined) {
      break
    }
    assetReadinessCache.delete(oldest)
  }
}

export function loadSharedAssetReadiness(
  key: string,
  loader: () => Promise<CachedAssetReadiness>,
  now = Date.now()
): Promise<CachedAssetReadiness> {
  const cached = assetReadinessCache.get(key)
  if (cached && cached.expiresAt > now) {
    return Promise.resolve(cached.readiness)
  }
  const existing = inFlightAssetReadiness.get(key)
  if (existing) {
    return existing
  }
  const pending = loader()
    .then((readiness) => {
      // Transient network failures are coalesced in flight but not cached across retries.
      if (readiness === 'ready' || readiness === 'not-ready') {
        const currentNow = Date.now()
        pruneAssetReadinessCache(currentNow)
        assetReadinessCache.set(key, { readiness, expiresAt: currentNow + ASSET_READINESS_TTL_MS })
      }
      return readiness
    })
    .finally(() => {
      if (inFlightAssetReadiness.get(key) === pending) {
        inFlightAssetReadiness.delete(key)
      }
    })
  inFlightAssetReadiness.set(key, pending)
  return pending
}

export async function loadSharedOlderReleases(
  cacheKey: string,
  settlesDelay: (tags: DatedReleaseTag[]) => boolean,
  now: number,
  loader: () => Promise<DatedReleaseTag[] | null>
): Promise<DatedReleaseTag[] | null> {
  const readSettled = (): DatedReleaseTag[] | null => {
    const cached = olderReleasesCache.get(cacheKey)
    return cached && cached.expiresAt > now && (cached.exhaustive || settlesDelay(cached.tags))
      ? cached.tags
      : null
  }
  while (true) {
    const settled = readSettled()
    if (settled) {
      return settled
    }
    const existing = inFlightOlderReleases.get(cacheKey)
    if (!existing) {
      break
    }
    const awaited = await existing
    const afterWait = readSettled()
    if (afterWait) {
      return afterWait
    }
    if (awaited === null) {
      return null
    }
  }
  const pending = loader()
    .then((tags) => {
      if (tags) {
        olderReleasesCache.set(cacheKey, {
          tags,
          expiresAt: now + OLDER_RELEASES_TTL_MS,
          exhaustive: !settlesDelay(tags)
        })
      }
      return tags
    })
    .finally(() => {
      if (inFlightOlderReleases.get(cacheKey) === pending) {
        inFlightOlderReleases.delete(cacheKey)
      }
    })
  inFlightOlderReleases.set(cacheKey, pending)
  return pending
}

export function resetReleaseDiscoveryCachesForTests(): void {
  atomFeedCache = null
  inFlightAtomFeed = null
  latestStableCache = null
  inFlightLatestStable = null
  assetReadinessCache.clear()
  inFlightAssetReadiness.clear()
  olderReleasesCache.clear()
  inFlightOlderReleases.clear()
}
