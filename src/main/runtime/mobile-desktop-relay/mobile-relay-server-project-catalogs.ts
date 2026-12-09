import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import { fetchPairedServerCatalog } from '../../../shared/sidebar-list/catalog/paired-server-catalog'
import type { PairedServerCatalog } from '../../../shared/sidebar-list/catalog/sidebar-project-catalog'
import { relayHostFence, type DescribedRelayHost } from './mobile-relay-host-descriptions'
import { SERVER_FETCH_TIMEOUT_MS } from './server-worktree-fetch'
import { PairedServerCatalogCache } from './mobile-relay-server-catalog-cache'
import {
  RelayServerCatalogHostTracker,
  withinFetchBound,
  type ProjectCatalogRelayHosts
} from './mobile-relay-server-catalog-listing'

export {
  withinFetchBound,
  type ProjectCatalogRelayHosts
} from './mobile-relay-server-catalog-listing'

type FetchTarget = { host: DescribedRelayHost; fence: string; previous: PairedServerCatalog | null }

// Fallback TTL below the 60 s phone poll for pre-ready/unwatched/failed retries; watch-covered servers skip TTL.
const CATALOG_CACHE_TTL_MS = 45_000
const MAX_CONCURRENT_SERVER_FETCHES = 4
const DRAINED_NOTIFY_COALESCE_MS = 50
const BATCH_NOTIFY_COALESCE_MS = 300
// Matches RelayHostListAnnouncer: three missed 60 s phone reads tear down watches and listeners.
const IDLE_TEARDOWN_MS = 3 * 60_000

/**
 * Fetches and caches paired servers' project catalogs for windowless/startup mobileRelay.projectSections reads.
 * Reads return cached catalogs immediately without awaiting remote RPCs, while bounded, cancellable
 * background fetches warm/refresh and push coalesced notifications when catalogs populate or change.
 */
export class MobileRelayServerProjectCatalogs {
  private readonly cache = new PairedServerCatalogCache()
  private readonly refreshing = new Map<string, number>()
  private readonly inFlightAborts = new Set<AbortController>()
  private readonly pendingQueue: FetchTarget[] = []
  private readonly queuedKeys = new Set<string>()
  private readonly tracker: RelayServerCatalogHostTracker
  private onCatalogsChanged: (() => void) | null = null
  private notifyTimer: ReturnType<typeof setTimeout> | null = null
  private notifyDeadline: number | null = null
  private notifyPending = false
  private idleTimer: ReturnType<typeof setTimeout> | null = null
  private activeWorkers = 0
  private disposed = false
  private nextSeq = 0

  constructor(
    private readonly hosts: ProjectCatalogRelayHosts,
    hostLabelOverrides: () => ReadonlyMap<ExecutionHostId, string>,
    private readonly now: () => number = Date.now,
    private readonly ttlMs: number = CATALOG_CACHE_TTL_MS
  ) {
    this.tracker = new RelayServerCatalogHostTracker(hosts, hostLabelOverrides, {
      onServerReturned: (environmentId) => {
        this.cache.bumpDirty(environmentId)
        void this.refreshReturnedServer(environmentId).catch(() => {})
      },
      onEnvironmentRetired: (environmentId) => {
        if (this.cache.retire(environmentId)) {
          this.markNotifyPending()
        }
      },
      onFencesPruned: (fences) => this.cache.pruneFences(fences),
      onCatalogChanged: (environmentId, host, fence) => {
        this.cache.bumpDirty(environmentId)
        if (host) {
          this.enqueueForHost(host, fence)
        }
      },
      onWatchDropped: (environmentId) => this.cache.bumpDirty(environmentId)
    })
  }

  async read(onCatalogsChanged?: () => void): Promise<PairedServerCatalog[]> {
    if (this.disposed) {
      return []
    }
    this.activate(onCatalogsChanged)
    const snapshot = await this.tracker.ensureListing()
    if (!snapshot || !this.tracker.isActive || this.disposed) {
      return []
    }
    const now = this.now()
    for (const host of snapshot.described) {
      const fence = relayHostFence(host.identity)
      if (host.health !== 'available') {
        this.tracker.closeWatch(host.environmentId)
        continue
      }
      this.tracker.ensureWatch(host, fence)
      const readyWatch = this.tracker.readyWatch(host.environmentId, fence)
      if (this.cache.needsFetch(host.environmentId, fence, readyWatch, now, this.ttlMs)) {
        this.enqueueForHost(host, fence)
      }
    }
    return this.cache.collect(snapshot.described, snapshot.fences)
  }

  /** Pause background watches/listeners while a live desktop window owns project sections. */
  pause(): void {
    if (this.tracker.isActive) {
      // Clear cached server catalogs so the window's fresher snapshot is preferred if the window later closes.
      this.deactivate(true)
    } else {
      this.cache.clear()
    }
  }

  dispose(): void {
    this.disposed = true
    this.deactivate(true)
  }

  private activate(onCatalogsChanged?: () => void): void {
    this.onCatalogsChanged = onCatalogsChanged ?? this.onCatalogsChanged
    clearTimeout(this.idleTimer ?? undefined)
    this.idleTimer = setTimeout(() => this.deactivate(false), IDLE_TEARDOWN_MS)
    this.idleTimer.unref?.()
    this.tracker.activate()
  }

  private deactivate(clearCache: boolean): void {
    this.tracker.deactivate()
    this.onCatalogsChanged = null
    this.refreshing.clear()
    this.pendingQueue.length = 0
    this.queuedKeys.clear()
    for (const controller of this.inFlightAborts) {
      controller.abort()
    }
    this.inFlightAborts.clear()
    clearTimeout(this.idleTimer ?? undefined)
    clearTimeout(this.notifyTimer ?? undefined)
    this.idleTimer = null
    this.notifyTimer = null
    this.notifyDeadline = null
    this.notifyPending = false
    if (clearCache) {
      this.cache.clear()
    } else {
      // Retain cached catalogs across idle/pause so a resuming phone does not lose server groups while refreshing.
      this.cache.markAllStale()
    }
  }

  private async refreshReturnedServer(environmentId: string): Promise<void> {
    const snapshot = await this.tracker.ensureListing()
    const host = snapshot?.byId.get(environmentId)
    if (!snapshot || !this.tracker.isActive || this.disposed || host?.health !== 'available') {
      return
    }
    const fence = relayHostFence(host.identity)
    this.tracker.ensureWatch(host, fence)
    const readyWatch = this.tracker.readyWatch(environmentId, fence)
    if (this.cache.needsFetch(environmentId, fence, readyWatch, this.now(), this.ttlMs)) {
      this.enqueueForHost(host, fence)
    }
  }

  private enqueueForHost(host: DescribedRelayHost, fence: string): void {
    const key = `${host.environmentId}\0${fence}`
    if (this.refreshing.has(key) || this.queuedKeys.has(key)) {
      return
    }
    const previous = this.cache.get(host.environmentId, fence)?.catalog ?? null
    this.queuedKeys.add(key)
    this.pendingQueue.push({ host, fence, previous })
    this.pumpQueue()
  }

  private pumpQueue(): void {
    while (
      this.activeWorkers < MAX_CONCURRENT_SERVER_FETCHES &&
      this.pendingQueue.length > 0 &&
      this.tracker.isActive &&
      !this.disposed
    ) {
      const target = this.pendingQueue.shift()!
      const key = `${target.host.environmentId}\0${target.fence}`
      this.queuedKeys.delete(key)
      if (
        this.refreshing.has(key) ||
        !this.tracker.fenceMatchesCached(target.host.environmentId, target.fence)
      ) {
        continue
      }
      this.activeWorkers += 1
      void this.runFetch(target, key)
        .catch(() => {})
        .finally(() => {
          this.activeWorkers -= 1
          this.pumpQueue()
          if (this.notifyPending && this.activeWorkers === 0 && this.pendingQueue.length === 0) {
            this.armNotify(DRAINED_NOTIFY_COALESCE_MS, true)
          }
        })
    }
  }

  private async runFetch(target: FetchTarget, key: string): Promise<void> {
    const epoch = this.tracker.epoch
    const { host, fence } = target
    const environmentId = host.environmentId
    const previous = this.cache.get(environmentId, fence)?.catalog ?? target.previous
    const seq = ++this.nextSeq
    const startedAt = this.now()
    const startedWatch = this.tracker.readyWatch(environmentId, fence)
    const startedDirtyVersion = this.cache.dirtyVersionOf(environmentId)
    const abortController = new AbortController()
    this.refreshing.set(key, seq)
    this.inFlightAborts.add(abortController)
    const opts = {
      timeoutMs: SERVER_FETCH_TIMEOUT_MS,
      expected: host.identity,
      signal: abortController.signal
    }
    let partialFailure = false
    const call = async (method: string) => {
      try {
        const response = await this.hosts.call(host, method, undefined, opts)
        // Older servers may omit project/setup RPCs; only transient errors or group-read failures withhold watch coverage.
        if (
          !response.ok &&
          (method === 'projectGroup.list' || response.error.code !== 'method_not_found')
        ) {
          partialFailure = true
        }
        return response
      } catch (error) {
        partialFailure = true
        throw error
      }
    }
    const bounded = await withinFetchBound(
      fetchPairedServerCatalog(environmentId, call, previous).catch(() => null),
      SERVER_FETCH_TIMEOUT_MS
    )
    if (bounded === undefined) {
      abortController.abort()
    }
    const fetched = bounded ?? null
    this.inFlightAborts.delete(abortController)
    if (this.refreshing.get(key) === seq) {
      this.refreshing.delete(key)
    }
    if (this.tracker.epoch !== epoch || !this.tracker.isActive || this.disposed) {
      return
    }
    const postSnapshot = await this.tracker.ensureListing()
    if (!postSnapshot || this.tracker.epoch !== epoch || !this.tracker.isActive || this.disposed) {
      return
    }
    if (
      this.cache.commit({
        environmentId,
        fence,
        fallbackPrevious: previous,
        seq,
        startedDirtyVersion,
        startedWatch: partialFailure ? null : startedWatch,
        fetched,
        postFences: postSnapshot.fences,
        now: startedAt
      })
    ) {
      this.markNotifyPending()
    }
    const currentHost =
      fetched !== null &&
      this.cache.dirtyVersionOf(environmentId) !== startedDirtyVersion &&
      postSnapshot.fences.get(environmentId) === fence
        ? postSnapshot.byId.get(environmentId)
        : undefined
    if (currentHost?.health === 'available') {
      this.enqueueForHost(currentHost, fence)
    }
  }

  private markNotifyPending(): void {
    if (!this.tracker.isActive || this.disposed || !this.onCatalogsChanged) {
      return
    }
    this.notifyPending = true
    const idle = this.activeWorkers <= 1 && this.pendingQueue.length === 0
    this.armNotify(idle ? DRAINED_NOTIFY_COALESCE_MS : BATCH_NOTIFY_COALESCE_MS, false)
  }

  private armNotify(delayMs: number, shorten: boolean): void {
    if (!this.tracker.isActive || this.disposed || !this.onCatalogsChanged) {
      return
    }
    const deadline = this.now() + delayMs
    if (
      this.notifyTimer &&
      (!shorten || (this.notifyDeadline !== null && this.notifyDeadline <= deadline))
    ) {
      return
    }
    clearTimeout(this.notifyTimer ?? undefined)
    this.notifyDeadline = deadline
    this.notifyTimer = setTimeout(() => {
      this.notifyTimer = null
      this.notifyDeadline = null
      this.notifyPending = false
      if (!this.tracker.isActive || this.disposed) {
        return
      }
      try {
        this.onCatalogsChanged?.()
      } catch {
        // Best-effort refresh signal after a background catalog update.
      }
    }, delayMs)
    this.notifyTimer.unref?.()
  }
}
