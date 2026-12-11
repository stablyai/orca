import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import { environmentStoreWriteCount } from '../../../shared/remote-runtime/host-store/runtime-environment-store-worker-client'
import type { MobileDesktopRelayHostWatch } from './mobile-desktop-relay-hosts'
import {
  describeRelayHostListing,
  relayHostFence,
  type DescribedRelayHost
} from './mobile-relay-host-descriptions'
import type {
  CachedRelayListing,
  ProjectCatalogRelayHosts,
  ReadyWatchHandle,
  WatchOpeningHandle
} from './mobile-relay-server-catalog-cache'
import { SERVER_FETCH_TIMEOUT_MS, withinFetchBound } from './server-worktree-fetch'

type ServerWatch = {
  fence: string
  watch: MobileDesktopRelayHostWatch | null
  opening: Promise<void> | null
  closed: boolean
  ready: boolean
}

export type HostTrackerCallbacks = {
  onServerReturned: (environmentId: string) => void
  onEnvironmentRetired: (environmentId: string) => void
  onFencesPruned: (fences: ReadonlyMap<string, string>) => void
  onCatalogChanged: (environmentId: string, host: DescribedRelayHost | null, fence: string) => void
  onWatchDropped: (environmentId: string) => void
}

/**
 * Caches paired-server host listings (invalidated by host events + store write count) and manages
 * shared `watchChanges` streams for windowless catalog reads.
 */
export class RelayServerCatalogHostTracker {
  private readonly watches = new Map<string, ServerWatch>()
  private readonly lastReportedInContact = new Map<string, boolean>()
  private readonly hostStops: (() => void)[] = []
  private cachedListing: CachedRelayListing | null = null
  private listingDirty = true
  private listingInFlight: Promise<CachedRelayListing | null> | null = null
  private active = false
  private activationEpoch = 0

  constructor(
    private readonly hosts: ProjectCatalogRelayHosts,
    private readonly hostLabelOverrides: () => ReadonlyMap<ExecutionHostId, string>,
    private readonly callbacks: HostTrackerCallbacks
  ) {}

  get epoch(): number {
    return this.activationEpoch
  }
  get isActive(): boolean {
    return this.active
  }

  activate(): void {
    if (this.active) {
      return
    }
    this.active = true
    const stopStatus = this.hosts.onStatusChanged((contact) => this.handleStatusChanged(contact))
    const stopRetired = this.hosts.onEnvironmentRetired((environmentId) =>
      this.handleEnvironmentRetired(environmentId)
    )
    const stopCatalog = this.hosts.onCatalogChanged?.(() => {
      if (this.active) {
        this.listingDirty = true
        this.lastReportedInContact.clear()
      }
    })
    this.hostStops.push(stopStatus, stopRetired)
    if (stopCatalog) {
      this.hostStops.push(stopCatalog)
    }
  }

  private handleStatusChanged(contact?: { environmentId: string; inContact: boolean }): void {
    if (!this.active) {
      return
    }
    if (!contact) {
      this.listingDirty = true
      this.lastReportedInContact.clear()
      return
    }
    if (this.lastReportedInContact.get(contact.environmentId) === contact.inContact) {
      return
    }
    this.lastReportedInContact.set(contact.environmentId, contact.inContact)
    if (contact.inContact) {
      this.listingDirty = true
      this.callbacks.onServerReturned(contact.environmentId)
      return
    }
    if (this.cachedListing?.byId.get(contact.environmentId)?.health === 'available') {
      this.listingDirty = true
      this.closeWatch(contact.environmentId)
    }
  }

  private handleEnvironmentRetired(environmentId: string): void {
    if (!this.active) {
      return
    }
    this.listingDirty = true
    this.lastReportedInContact.delete(environmentId)
    this.closeWatch(environmentId)
    if (this.cachedListing) {
      this.cachedListing.byId.delete(environmentId)
      this.cachedListing.fences.delete(environmentId)
      this.cachedListing.described = this.cachedListing.described.filter(
        (host) => host.environmentId !== environmentId
      )
    }
    this.callbacks.onEnvironmentRetired(environmentId)
  }

  deactivate(): void {
    this.active = false
    this.activationEpoch += 1
    this.listingDirty = true
    this.cachedListing = null
    this.listingInFlight = null
    this.lastReportedInContact.clear()
    this.hostStops.splice(0).forEach((stop) => stop())
    for (const watch of this.watches.values()) {
      watch.closed = true
      watch.watch?.close()
    }
    this.watches.clear()
  }

  fenceMatchesCached(environmentId: string, fence: string): boolean {
    return !this.cachedListing || this.cachedListing.fences.get(environmentId) === fence
  }

  async ensureListing(): Promise<CachedRelayListing | null> {
    if (this.isCachedListingFresh()) {
      return this.cachedListing
    }
    if (!this.listingInFlight) {
      const loading = this.loadListing(this.activationEpoch).finally(() => {
        if (this.listingInFlight === loading) {
          this.listingInFlight = null
        }
      })
      this.listingInFlight = loading
    }
    return this.listingInFlight
  }

  ensureWatch(host: DescribedRelayHost, fence: string): WatchOpeningHandle | undefined {
    if (!this.active) {
      return undefined
    }
    const existing = this.watches.get(host.environmentId)
    if (existing) {
      if (!existing.closed && existing.fence === fence && existing.watch?.current() !== false) {
        return existing.opening
          ? {
              opening: existing.opening,
              cancel: () => this.closeWatch(host.environmentId, existing)
            }
          : undefined
      }
      this.dropWatch(host.environmentId, existing, existing.fence === fence)
    }
    const state: ServerWatch = { fence, watch: null, opening: null, closed: false, ready: false }
    this.watches.set(host.environmentId, state)
    const environmentId = host.environmentId
    const drop = (): void => {
      if (this.watches.get(environmentId) === state) {
        this.dropWatch(environmentId, state, true)
      }
    }
    const attach = (watch: MobileDesktopRelayHostWatch): void => {
      if (state.closed || this.watches.get(environmentId) !== state) {
        watch.close()
      } else {
        state.watch = watch
      }
    }
    let watchOrPromise: MobileDesktopRelayHostWatch | Promise<MobileDesktopRelayHostWatch>
    try {
      watchOrPromise = this.hosts.watchChanges(host, host.identity, {
        // The opening ready alone does not re-fetch immediately; pre-ready fetches remain TTL-bound.
        onChange: ({ catalog }) => this.handleWatchChange(state, environmentId, fence, catalog),
        onClose: drop
      })
    } catch {
      drop()
      return undefined
    }
    if ('close' in watchOrPromise) {
      attach(watchOrPromise)
      return undefined
    }
    const opening = Promise.resolve(watchOrPromise)
      .then(attach, drop)
      .finally(() => {
        if (state.opening === opening) {
          state.opening = null
        }
      })
    state.opening = opening
    return { opening, cancel: () => this.closeWatch(environmentId, state) }
  }

  private handleWatchChange(
    state: ServerWatch,
    environmentId: string,
    fence: string,
    catalog: boolean
  ): void {
    if (state.closed || this.watches.get(environmentId) !== state) {
      return
    }
    if (!state.ready) {
      state.ready = true
      return
    }
    if (!catalog || !this.active) {
      return
    }
    const currentHost =
      this.cachedListing?.fences.get(environmentId) === fence
        ? (this.cachedListing.byId.get(environmentId) ?? null)
        : null
    this.callbacks.onCatalogChanged(
      environmentId,
      currentHost?.health === 'available' ? currentHost : null,
      fence
    )
  }

  /** Returns the active watch handle iff it is ready and current under `fence`. */
  readyWatch(environmentId: string, fence: string): ReadyWatchHandle | null {
    const state = this.watches.get(environmentId)
    if (!state || state.closed || state.fence !== fence) {
      return null
    }
    if (state.watch?.current() === false) {
      this.dropWatch(environmentId, state, true)
      return null
    }
    return state.ready ? state : null
  }

  private dropWatch(environmentId: string, state: ServerWatch, notifyIfReady: boolean): void {
    if (notifyIfReady && state.ready) {
      this.callbacks.onWatchDropped(environmentId)
    }
    this.closeWatch(environmentId, state)
  }

  closeWatch(environmentId: string, expected?: ServerWatch): boolean {
    const state = this.watches.get(environmentId)
    if (!state || (expected && state !== expected)) {
      return false
    }
    this.watches.delete(environmentId)
    state.closed = true
    state.watch?.close()
    return true
  }

  private isCachedListingFresh(): boolean {
    return (
      this.cachedListing !== null &&
      !this.listingDirty &&
      this.cachedListing.storeWrites === environmentStoreWriteCount()
    )
  }

  private async loadListing(epoch: number): Promise<CachedRelayListing | null> {
    for (let attempt = 0; attempt < 2; attempt++) {
      this.listingDirty = false
      const startWrites = environmentStoreWriteCount()
      const listing = await withinFetchBound(
        Promise.resolve()
          .then(() => this.hosts.list())
          .catch(() => undefined),
        SERVER_FETCH_TIMEOUT_MS
      )
      if (this.activationEpoch !== epoch || !this.active) {
        return null
      }
      if (!listing) {
        this.listingDirty = true
        return null
      }
      const endWrites = environmentStoreWriteCount()
      const described = describeRelayHostListing(listing, this.hostLabelOverrides())
      const byId = new Map(described.map((host) => [host.environmentId, host]))
      const fences = new Map(listing.environments.map((env) => [env.id, relayHostFence(env)]))
      const next: CachedRelayListing = { described, byId, fences, storeWrites: endWrites }
      this.cachedListing = next
      described.forEach((host) =>
        this.lastReportedInContact.set(host.environmentId, host.health === 'available')
      )
      this.watches.forEach((watch, id) => {
        if (fences.get(id) !== watch.fence) {
          this.closeWatch(id, watch)
        }
      })
      this.callbacks.onFencesPruned(fences)
      if (!this.listingDirty && startWrites === endWrites) {
        return next
      }
    }
    return this.cachedListing
  }
}
