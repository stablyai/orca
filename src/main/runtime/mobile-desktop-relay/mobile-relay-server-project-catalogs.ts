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

type CachedCatalog = { fence: string; catalog: PairedServerCatalog | null; attemptedAt: number }
type FetchTarget = { host: DescribedRelayHost; fence: string; previous: PairedServerCatalog | null }
type InFlightFetch = {
  environmentId: string
  fence: string
  previous: PairedServerCatalog | null
  promise: Promise<void>
  fetched: PairedServerCatalog | null
  settled: boolean
  committed: boolean
  changed: boolean
}

const CATALOG_CACHE_TTL_MS = 15_000
const COLD_CATALOG_WAIT_MS = 1_500
const MAX_CONCURRENT_SERVER_FETCHES = 4
const LATE_FLUSH_COALESCE_MS = 50

/** Fetches and caches paired servers' project catalogs for windowless/startup mobileRelay.projectSections reads. */
export class MobileRelayServerProjectCatalogs {
  private readonly cache = new Map<string, CachedCatalog>()
  private readonly refreshing = new Map<string, InFlightFetch>()
  private readonly pendingLate = new Set<InFlightFetch>()
  private pendingLateCallback: (() => void) | null = null
  private lateFlushTimer: ReturnType<typeof setTimeout> | null = null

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
    const initialFences = fencesOf(listing)
    this.pruneStaleFences(initialFences)
    const described = describeRelayHostListing(listing, this.hostLabelOverrides())
    const now = this.now()
    const toFetch = described.flatMap<FetchTarget>((host) => {
      const fence = relayHostFence(host.identity)
      const cached = this.cache.get(host.environmentId)
      const valid = cached?.fence === fence ? cached : null
      return host.health === 'available' && (!valid || now - valid.attemptedAt >= this.ttlMs)
        ? [{ host, fence, previous: valid?.catalog ?? null }]
        : []
    })
    if (toFetch.length === 0) {
      return this.collectCatalogs(described, initialFences)
    }

    const active: InFlightFetch[] = []
    const batch = this.runBoundedFetches(toFetch, active)
    const finished = await withinFetchBound(batch, COLD_CATALOG_WAIT_MS)
    const postListing = await this.listSafely()
    const committedHere = new Set<InFlightFetch>()
    let result: PairedServerCatalog[] = []
    if (postListing) {
      const postFences = fencesOf(postListing)
      this.pruneStaleFences(postFences)
      for (const entry of active) {
        if (entry.settled) {
          this.commitFetch(entry, postFences)
          committedHere.add(entry)
        }
      }
      result = this.collectCatalogs(described, postFences)
    }
    if (finished === undefined) {
      this.watchLateFetches(batch, active, committedHere, onLateCatalogPopulated)
    }
    return result
  }

  private async runBoundedFetches(
    items: readonly FetchTarget[],
    active: InFlightFetch[]
  ): Promise<true> {
    let cursor = 0
    const worker = async (): Promise<void> => {
      while (cursor < items.length) {
        const entry = this.startOrJoinFetch(items[cursor++]!)
        active.push(entry)
        await entry.promise
      }
    }
    const count = Math.min(MAX_CONCURRENT_SERVER_FETCHES, items.length)
    await Promise.all(Array.from({ length: count }, worker))
    return true
  }

  private startOrJoinFetch({ host, fence, previous }: FetchTarget): InFlightFetch {
    const key = `${host.environmentId}\0${fence}`
    const existing = this.refreshing.get(key)
    if (existing) {
      return existing
    }
    const entry: InFlightFetch = {
      environmentId: host.environmentId,
      fence,
      previous,
      promise: Promise.resolve(),
      fetched: null,
      settled: false,
      committed: false,
      changed: false
    }
    entry.promise = fetchPairedServerCatalog(
      host.environmentId,
      (method) =>
        this.hosts.call(host, method, undefined, {
          timeoutMs: SERVER_FETCH_TIMEOUT_MS,
          expected: host.identity
        }),
      previous
    )
      .then(
        (catalog) => void (entry.fetched = catalog),
        () => void (entry.fetched = null)
      )
      .finally(() => {
        entry.settled = true
        if (this.refreshing.get(key) === entry) {
          this.refreshing.delete(key)
        }
      })
    this.refreshing.set(key, entry)
    return entry
  }

  private watchLateFetches(
    batch: Promise<true>,
    active: readonly InFlightFetch[],
    committedHere: ReadonlySet<InFlightFetch>,
    onLate?: () => void
  ): void {
    const queued = new Set<InFlightFetch>(committedHere)
    const queue = (entry: InFlightFetch): void => {
      if (queued.has(entry) || (entry.committed && !entry.changed)) {
        return
      }
      queued.add(entry)
      this.pendingLate.add(entry)
      this.pendingLateCallback = onLate ?? this.pendingLateCallback
      if (!this.lateFlushTimer) {
        this.lateFlushTimer = setTimeout(() => void this.flushLate(), LATE_FLUSH_COALESCE_MS)
        this.lateFlushTimer.unref?.()
      }
    }
    for (const entry of active) {
      if (!queued.has(entry)) {
        void (entry.settled ? queue(entry) : entry.promise.then(() => queue(entry)))
      }
    }
    void batch.then(() => active.forEach(queue))
  }

  private async flushLate(): Promise<void> {
    this.lateFlushTimer = null
    const entries = [...this.pendingLate]
    const callback = this.pendingLateCallback
    this.pendingLate.clear()
    this.pendingLateCallback = null
    const uncommitted = entries.filter((entry) => !entry.committed)
    const postListing = uncommitted.length > 0 ? await this.listSafely() : undefined
    if (postListing) {
      const postFences = fencesOf(postListing)
      this.pruneStaleFences(postFences)
      uncommitted.forEach((entry) => this.commitFetch(entry, postFences))
    }
    if (callback && entries.some((entry) => entry.committed && entry.changed)) {
      try {
        callback()
      } catch {
        // Best-effort refresh signal after a timed-out read.
      }
    }
  }

  private commitFetch(entry: InFlightFetch, postFences: ReadonlyMap<string, string>): void {
    if (entry.committed) {
      return
    }
    entry.committed = true
    if (postFences.get(entry.environmentId) !== entry.fence) {
      if (this.cache.get(entry.environmentId)?.fence === entry.fence) {
        this.cache.delete(entry.environmentId)
      }
      return
    }
    entry.changed = entry.fetched !== null && !isDeepStrictEqual(entry.fetched, entry.previous)
    // Preserve previous reference when unchanged or failed so downstream catalog caches stay warm.
    const catalog = entry.changed ? entry.fetched : (entry.previous ?? entry.fetched)
    this.cache.set(entry.environmentId, { fence: entry.fence, catalog, attemptedAt: this.now() })
  }

  private collectCatalogs(
    described: readonly DescribedRelayHost[],
    fences: ReadonlyMap<string, string>
  ): PairedServerCatalog[] {
    return described.flatMap((host) => {
      const fence = relayHostFence(host.identity)
      const cached = this.cache.get(host.environmentId)
      return fences.get(host.environmentId) === fence && cached?.fence === fence && cached.catalog
        ? [cached.catalog]
        : []
    })
  }

  private listSafely(): Promise<MobileDesktopRelayListing | undefined> {
    const listed = Promise.resolve()
      .then(() => this.hosts.list())
      .catch(() => undefined)
    return withinFetchBound(listed, SERVER_FETCH_TIMEOUT_MS)
  }

  private pruneStaleFences(fences: ReadonlyMap<string, string>): void {
    for (const [id, cached] of this.cache) {
      if (fences.get(id) !== cached.fence) {
        this.cache.delete(id)
      }
    }
  }
}

const fencesOf = (listing: MobileDesktopRelayListing): Map<string, string> =>
  new Map(listing.environments.map((env) => [env.id, relayHostFence(env)]))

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
