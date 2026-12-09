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

type CachedCatalog = {
  fence: string
  catalog: PairedServerCatalog | null
  attemptedAt: number
  seq: number
}
type FetchTarget = { host: DescribedRelayHost; fence: string; previous: PairedServerCatalog | null }
type InFlightFetch = {
  environmentId: string
  fence: string
  previous: PairedServerCatalog | null
  seq: number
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
  private nextSeq = 0

  constructor(
    private readonly hosts: Pick<MobileDesktopRelayHosts, 'list' | 'call'>,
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
    let onLateStart: ((entry: InFlightFetch) => void) | null = null
    let cursor = 0
    const worker = async (): Promise<void> => {
      while (cursor < toFetch.length) {
        const entry = this.startOrJoinFetch(toFetch[cursor++]!)
        active.push(entry)
        onLateStart?.(entry)
        await entry.promise
      }
    }
    const pool = Math.min(MAX_CONCURRENT_SERVER_FETCHES, toFetch.length)
    const batch = Promise.all(Array.from({ length: pool }, worker))
    const finished = await withinFetchBound(batch, COLD_CATALOG_WAIT_MS)
    const postListing = await this.listSafely()
    const committedHere = new Set<InFlightFetch>()
    let result: PairedServerCatalog[] = []
    if (postListing) {
      const postFences = fencesOf(postListing)
      this.pruneStaleFences(postFences)
      active
        .filter((entry) => entry.settled)
        .forEach((entry) => {
          this.commitFetch(entry, postFences)
          committedHere.add(entry)
        })
      result = this.collectCatalogs(described, postFences)
    }
    if (finished === undefined) {
      onLateStart = this.watchLateFetches(batch, active, committedHere, onLateCatalogPopulated)
    }
    return result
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
      seq: ++this.nextSeq,
      promise: Promise.resolve(),
      fetched: null,
      settled: false,
      committed: false,
      changed: false
    }
    const opts = { timeoutMs: SERVER_FETCH_TIMEOUT_MS, expected: host.identity }
    entry.promise = fetchPairedServerCatalog(
      host.environmentId,
      (m) => this.hosts.call(host, m, undefined, opts),
      previous
    )
      .then(
        (c) => void (entry.fetched = c),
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
    batch: Promise<unknown>,
    active: readonly InFlightFetch[],
    committedHere: ReadonlySet<InFlightFetch>,
    onLate?: () => void
  ): (entry: InFlightFetch) => void {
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
    const watch = (entry: InFlightFetch): void => {
      if (!queued.has(entry)) {
        void (entry.settled ? queue(entry) : entry.promise.then(() => queue(entry)))
      }
    }
    active.forEach(watch)
    void batch.then(() => active.forEach(queue))
    return watch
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
    const existing = this.cache.get(entry.environmentId)
    if (postFences.get(entry.environmentId) !== entry.fence) {
      if (existing?.fence === entry.fence) {
        this.cache.delete(entry.environmentId)
      }
      return
    }
    const sameFenceExisting = existing?.fence === entry.fence ? existing : null
    if (entry.fetched !== null && sameFenceExisting && sameFenceExisting.seq > entry.seq) {
      return
    }
    const previous = sameFenceExisting?.catalog ?? entry.previous
    entry.changed = entry.fetched !== null && !isDeepStrictEqual(entry.fetched, previous)
    // Preserve previous reference when unchanged or failed; failed attempts never advance seq.
    const catalog = entry.changed ? entry.fetched : (previous ?? entry.fetched)
    const seq = entry.fetched !== null ? entry.seq : (sameFenceExisting?.seq ?? 0)
    this.cache.set(entry.environmentId, {
      fence: entry.fence,
      catalog,
      attemptedAt: this.now(),
      seq
    })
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
    this.cache.forEach((cached, id) => {
      if (fences.get(id) !== cached.fence) {
        this.cache.delete(id)
      }
    })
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
