import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import { environmentStoreWriteCount } from '../../../shared/remote-runtime/host-store/runtime-environment-store-worker-client'
import type {
  MobileDesktopRelayHostWatch,
  MobileDesktopRelayHosts,
  MobileDesktopRelayListing
} from './mobile-desktop-relay-hosts'
import {
  describeRelayHostListing,
  relayHostFence,
  type DescribedRelayHost
} from './mobile-relay-host-descriptions'
import { SERVER_FETCH_TIMEOUT_MS } from './server-worktree-fetch'

export type ProjectCatalogRelayHosts = Pick<
  MobileDesktopRelayHosts,
  'list' | 'call' | 'onStatusChanged' | 'onEnvironmentRetired' | 'onCatalogChanged' | 'watchChanges'
>

export type CachedRelayListing = {
  described: DescribedRelayHost[]
  byId: Map<string, DescribedRelayHost>
  fences: Map<string, string>
  storeWrites: number
}

export type ReadyWatchHandle = { readonly fence: string }

type ServerWatch = {
  fence: string
  watch: MobileDesktopRelayHostWatch | null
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
    const stopStatus = this.hosts.onStatusChanged((contact) => {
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
      const wasAvailable =
        this.cachedListing?.byId.get(contact.environmentId)?.health === 'available'
      if (wasAvailable) {
        this.listingDirty = true
        this.closeWatch(contact.environmentId)
      }
    })
    const stopRetired = this.hosts.onEnvironmentRetired((environmentId) => {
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
    })
    const stopCatalog = this.hosts.onCatalogChanged?.(() => {
      if (this.active) {
        this.listingDirty = true
        this.lastReportedInContact.clear()
      }
    })
    for (const stop of [stopStatus, stopRetired, stopCatalog]) {
      if (stop) {
        this.hostStops.push(stop)
      }
    }
  }

  deactivate(): void {
    this.active = false
    this.activationEpoch += 1
    this.listingDirty = true
    this.cachedListing = null
    this.listingInFlight = null
    this.lastReportedInContact.clear()
    for (const stop of this.hostStops.splice(0)) {
      stop()
    }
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
      const epoch = this.activationEpoch
      const loading = this.loadListing(epoch).finally(() => {
        if (this.listingInFlight === loading) {
          this.listingInFlight = null
        }
      })
      this.listingInFlight = loading
    }
    return this.listingInFlight
  }

  ensureWatch(host: DescribedRelayHost, fence: string): void {
    if (!this.active) {
      return
    }
    const existing = this.watches.get(host.environmentId)
    if (existing) {
      if (!existing.closed && existing.fence === fence && existing.watch?.current() !== false) {
        return
      }
      if (existing.ready && existing.fence === fence) {
        this.callbacks.onWatchDropped(host.environmentId)
      }
      this.closeWatch(host.environmentId, existing)
    }
    const state: ServerWatch = { fence, watch: null, closed: false, ready: false }
    this.watches.set(host.environmentId, state)
    const environmentId = host.environmentId
    const drop = (): void => {
      if (this.watches.get(environmentId) === state) {
        if (state.ready) {
          this.callbacks.onWatchDropped(environmentId)
        }
        this.closeWatch(environmentId, state)
      }
    }
    void Promise.resolve(
      this.hosts.watchChanges(host, host.identity, {
        // The opening ready alone does not re-fetch immediately; pre-ready fetches remain TTL-bound.
        onChange: ({ catalog }) => {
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
        },
        onClose: drop
      })
    ).then((watch) => {
      if (state.closed || this.watches.get(environmentId) !== state) {
        watch.close()
      } else {
        state.watch = watch
      }
    }, drop)
  }

  /** Returns the active watch handle iff it is ready and current under `fence`. */
  readyWatch(environmentId: string, fence: string): ReadyWatchHandle | null {
    const state = this.watches.get(environmentId)
    if (!state || state.closed || state.fence !== fence) {
      return null
    }
    if (state.watch?.current() === false) {
      if (state.ready) {
        this.callbacks.onWatchDropped(environmentId)
      }
      this.closeWatch(environmentId, state)
      return null
    }
    return state.ready ? state : null
  }

  closeWatch(environmentId: string, expected?: ServerWatch): void {
    const state = this.watches.get(environmentId)
    if (!state || (expected && state !== expected)) {
      return
    }
    this.watches.delete(environmentId)
    state.closed = true
    state.watch?.close()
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
      const listing = await this.listSafely()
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
      const fences = fencesOf(listing)
      const next: CachedRelayListing = { described, byId, fences, storeWrites: endWrites }
      this.cachedListing = next
      for (const host of described) {
        this.lastReportedInContact.set(host.environmentId, host.health === 'available')
      }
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

  private listSafely(): Promise<MobileDesktopRelayListing | undefined> {
    const listed = Promise.resolve()
      .then(() => this.hosts.list())
      .catch(() => undefined)
    return withinFetchBound(listed, SERVER_FETCH_TIMEOUT_MS)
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
