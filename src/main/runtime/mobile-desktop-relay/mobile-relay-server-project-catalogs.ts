import { isDeepStrictEqual } from 'node:util'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import { fetchPairedServerCatalog } from '../../../shared/sidebar-list/catalog/paired-server-catalog'
import type { PairedServerCatalog } from '../../../shared/sidebar-list/catalog/sidebar-project-catalog'
import type {
  MobileDesktopRelayHosts,
  MobileDesktopRelayListing
} from './mobile-desktop-relay-hosts'
import {
  describeRelayHostListing,
  relayHostFence,
  type DescribedRelayHost
} from './mobile-relay-host-descriptions'
import { SERVER_FETCH_TIMEOUT_MS } from './server-worktree-fetch'

type CachedServerCatalog = {
  fence: string
  catalog: PairedServerCatalog | null
  attemptedAt: number
}

type FetchOutcome =
  | { kind: 'ok'; catalog: PairedServerCatalog; populatedCache: boolean }
  | { kind: 'failed' }
  | { kind: 'fenced-out' }

type HostCatalogRead = {
  environmentId: string
  fence: string
  catalog: PairedServerCatalog
}

const CATALOG_CACHE_TTL_MS = 15_000
const COLD_CATALOG_WAIT_MS = 1_500

/** Fetches and caches paired servers' project catalogs for windowless/startup mobileRelay.projectSections reads. */
export class MobileRelayServerProjectCatalogs {
  private readonly cache = new Map<string, CachedServerCatalog>()
  private readonly refreshing = new Map<string, Promise<FetchOutcome>>()
  private readonly lateNotified = new WeakSet<Promise<FetchOutcome>>()

  constructor(
    private readonly hosts: MobileDesktopRelayHosts,
    private readonly hostLabelOverrides: () => ReadonlyMap<ExecutionHostId, string>,
    private readonly now: () => number = Date.now,
    private readonly ttlMs: number = CATALOG_CACHE_TTL_MS
  ) {}

  async read(onLateCatalogPopulated?: () => void): Promise<PairedServerCatalog[]> {
    const listing = await this.listSafely()
    if (!listing) {
      return []
    }
    this.pruneStaleFences(fencesOf(listing))
    const described = describeRelayHostListing(listing, this.hostLabelOverrides())
    const reads = await Promise.all(
      described.map((host) => this.readHost(host, onLateCatalogPopulated))
    )
    const postListing = await this.listSafely()
    if (!postListing) {
      return []
    }
    const postFences = fencesOf(postListing)
    this.pruneStaleFences(postFences)
    const catalogs: PairedServerCatalog[] = []
    for (const read of reads) {
      if (read && postFences.get(read.environmentId) === read.fence) {
        catalogs.push(read.catalog)
      }
    }
    return catalogs
  }

  private listSafely(): Promise<MobileDesktopRelayListing | undefined> {
    return withinFetchBound(
      Promise.resolve()
        .then(() => this.hosts.list())
        .catch(() => undefined),
      SERVER_FETCH_TIMEOUT_MS
    )
  }

  private pruneStaleFences(fences: ReadonlyMap<string, string>): void {
    for (const [environmentId, cached] of this.cache) {
      if (fences.get(environmentId) !== cached.fence) {
        this.cache.delete(environmentId)
      }
    }
  }

  private async readHost(
    host: DescribedRelayHost,
    onLateCatalogPopulated?: () => void
  ): Promise<HostCatalogRead | null> {
    const fence = relayHostFence(host.identity)
    const cached = this.cache.get(host.environmentId)
    const validCached = cached && cached.fence === fence ? cached : null
    const cachedRead = validCached?.catalog
      ? { environmentId: host.environmentId, fence, catalog: validCached.catalog }
      : null
    if (host.health !== 'available') {
      return cachedRead
    }
    if (validCached && this.now() - validCached.attemptedAt < this.ttlMs) {
      return cachedRead
    }
    const key = `${host.environmentId}\0${fence}`
    let inFlight = this.refreshing.get(key)
    if (!inFlight) {
      inFlight = this.fetchHost(host, fence, validCached?.catalog ?? null).finally(() => {
        this.refreshing.delete(key)
      })
      this.refreshing.set(key, inFlight)
    }
    const outcome = await withinFetchBound(inFlight, COLD_CATALOG_WAIT_MS)
    if (outcome === undefined) {
      if (onLateCatalogPopulated && !this.lateNotified.has(inFlight)) {
        this.lateNotified.add(inFlight)
        void inFlight
          .then((late) => {
            if (late.kind === 'ok' && late.populatedCache) {
              try {
                onLateCatalogPopulated()
              } catch {
                // Best-effort refresh signal after a timed-out read.
              }
            }
          })
          .catch(() => {})
      }
      return cachedRead
    }
    if (outcome.kind === 'ok') {
      return { environmentId: host.environmentId, fence, catalog: outcome.catalog }
    }
    return outcome.kind === 'fenced-out' ? null : cachedRead
  }

  private async fetchHost(
    host: DescribedRelayHost,
    fence: string,
    previous: PairedServerCatalog | null
  ): Promise<FetchOutcome> {
    let fetched: PairedServerCatalog | null = null
    try {
      fetched = await fetchPairedServerCatalog(
        host.environmentId,
        (method) =>
          this.hosts.call(host, method, undefined, {
            timeoutMs: SERVER_FETCH_TIMEOUT_MS,
            expected: host.identity
          }),
        previous
      )
    } catch {
      fetched = null
    }
    const postListing = await this.listSafely()
    const fenceStillMatches =
      postListing?.environments.some(
        (entry) => entry.id === host.environmentId && relayHostFence(entry) === fence
      ) ?? false
    if (!fenceStillMatches) {
      if (this.cache.get(host.environmentId)?.fence === fence) {
        this.cache.delete(host.environmentId)
      }
      return { kind: 'fenced-out' }
    }
    if (!fetched) {
      this.cache.set(host.environmentId, { fence, catalog: previous, attemptedAt: this.now() })
      return { kind: 'failed' }
    }
    const populatedCache = !isDeepStrictEqual(fetched, previous)
    this.cache.set(host.environmentId, { fence, catalog: fetched, attemptedAt: this.now() })
    return { kind: 'ok', catalog: fetched, populatedCache }
  }
}

function fencesOf(listing: MobileDesktopRelayListing): Map<string, string> {
  return new Map(
    listing.environments.map((environment) => [environment.id, relayHostFence(environment)])
  )
}

/** Bound waiting even while a call sits in the desktop queue, before its own timeout starts. */
export async function withinFetchBound<T>(
  promise: Promise<T>,
  timeoutMs: number
): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const bound = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), timeoutMs)
  })
  try {
    return await Promise.race([promise, bound])
  } finally {
    clearTimeout(timer)
  }
}
