import { observeEnvironmentStoreReads } from '../../../../shared/remote-runtime/host-store/runtime-environment-store-read-observation'
import { newPairedServerEntry, publishRefresh, type ServerEntry } from './paired-server-rows-state'
import { pairedServerRowsSnapshot } from './paired-server-rows-snapshot'
import { watchPairedServerRows } from './paired-server-rows-watch'
import { ProducerRevision } from '../producer-revision'
import { environmentStoreWriteCount } from '../../../../shared/remote-runtime/host-store/runtime-environment-store-worker-client'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { describePairedServerHosts } from '../../../../shared/remote-runtime/host-catalog/paired-server-hosts'
import type { FetchedServerWorktreeRows } from '../../mobile-desktop-relay/server-worktree-fetch'
import type { PairedServerRowsSnapshot } from '../../../../shared/sidebar-list/feed-facts/paired-server-rows'
import type {
  MobileDesktopRelayListing,
  MobileDesktopRelayHosts
} from '../../mobile-desktop-relay/mobile-desktop-relay-hosts'
import {
  describeRelayHostListing,
  relayHostFence
} from '../../mobile-desktop-relay/mobile-relay-host-descriptions'
import type {
  RowsRefresh,
  ServerRowsListener,
  ServerWorktreeRows
} from '../../mobile-desktop-relay/mobile-relay-host-rows-reads'
import { ServerReadsInParts } from '../../mobile-desktop-relay/server-reads-in-parts'
import type { WorkspaceSearchServer } from '../../mobile-desktop-relay/mobile-relay-host-catalog'
import type { PairedServerCatalog } from '../../../../shared/sidebar-list/catalog/sidebar-project-catalog'
import { fetchPairedServerEntry } from './paired-server-rows-fetch'

// Owner-approved fallback for changes a server announces no event for (status-only, older servers).
export const FALLBACK_REFRESH_MS = 30_000

/** Cache paired-server rows without a window; refresh on contact/events/reads and, with fallback demand, every 30s. Contact gaps and server restarts make rows unverifiable until the next fetch; only removal/re-pair drops them. */
export class PairedServerRowsProducer implements ServerWorktreeRows {
  private readonly servers = new Map<string, ServerEntry>()
  // Only a read started after this watch closed can confirm its rows again.
  private readonly watchGaps = new WeakMap<ServerEntry, object>()
  // The fetch consumes catalogStale before it awaits the replacement catalog.
  private readonly readingCatalog = new WeakSet<ServerEntry>()
  private hosts: MobileDesktopRelayHosts | null = null
  readonly reads = new ServerReadsInParts()
  private attachment: object | null = null
  private sourceGeneration = 0
  private detachHosts: (() => void) | null = null
  private refreshListing: Promise<void> | null = null
  private listingDirty = false
  private displayedHosts = ''
  private lastListing: MobileDesktopRelayListing | null = null
  private readonly rowListeners = new Set<ServerRowsListener>()
  readonly revision = new ProducerRevision()

  constructor(
    private readonly options: {
      /** Null refreshes on contact and change events alone. */
      fallbackDemand: (() => boolean) | null
      hostLabelOverrides: () => ReadonlyMap<ExecutionHostId, string>
    }
  ) {}

  attach(hosts: MobileDesktopRelayHosts): () => void {
    this.detachHosts?.()
    const attachment = {}
    this.attachment = attachment
    this.hosts = hosts
    const changed = (): void => {
      if (this.attachment !== attachment) {
        return
      }
      this.listingDirty = true
      this.refreshListing ??= this.refreshInvalidatedListing().finally(() => {
        this.refreshListing = null
      })
      void this.refreshListing.catch((error: unknown) =>
        console.warn('[paired-server-rows] could not list servers', error)
      )
    }
    const stopStatus = hosts.onStatusChanged((contact) => {
      if (this.attachment !== attachment) {
        return
      }
      const entry = contact ? this.servers.get(contact.environmentId) : undefined
      if (entry && contact && !contact.inContact && entry.inContact) {
        this.sourceGeneration++
        entry.inContact = false
        entry.contactGeneration++
        this.unconfirm(entry)
      }
      changed()
    })
    const stopRetired = hosts.onEnvironmentRetired((environmentId) => {
      if (this.attachment !== attachment) {
        return
      }
      const entry = this.servers.get(environmentId)
      if (entry) {
        this.sourceGeneration++
        this.retire(entry)
      }
      changed()
    })
    const stopCatalog = hosts.onCatalogChanged?.(changed)
    const stopVmState = hosts.onVmStateChanged?.(changed)
    const { fallbackDemand } = this.options
    const fallback =
      fallbackDemand &&
      setInterval(() => {
        for (const entry of fallbackDemand() ? this.servers.values() : []) {
          if (entry.inContact) {
            void this.refresh(entry.environmentId)
          }
        }
      }, FALLBACK_REFRESH_MS)
    fallback?.unref?.()
    const detach = (): void => {
      if (this.attachment !== attachment) {
        return
      }
      this.attachment = null
      this.hosts = null
      this.lastListing = null
      this.detachHosts = null
      this.sourceGeneration++
      clearInterval(fallback ?? undefined)
      stopStatus()
      stopRetired()
      stopCatalog?.()
      stopVmState?.()
      for (const entry of this.servers.values()) {
        this.retire(entry)
      }
      this.displayedHosts = ''
      this.revision.bump()
    }
    this.detachHosts = detach
    changed()
    return detach
  }

  async sync(): Promise<void> {
    await this.withPreparedListing(() => {})
  }

  async snapshot(): Promise<PairedServerRowsSnapshot> {
    return this.withPreparedSnapshot((snapshot) => snapshot)
  }

  /** Synchronous view of already-cached paired-server rows without awaiting a listing refresh. */
  peekSnapshot(): PairedServerRowsSnapshot {
    return pairedServerRowsSnapshot(
      this.lastListing,
      this.servers.values(),
      this.revision.value,
      this.options.hostLabelOverrides()
    )
  }

  /** Keeps fresh host facts and their complete synchronous consumption in one continuation. */
  async withPreparedSnapshot<T>(consume: (snapshot: PairedServerRowsSnapshot) => T): Promise<T> {
    return this.withPreparedListing((listing) => consume(this.snapshotFromListing(listing)))
  }

  private async refreshInvalidatedListing(): Promise<void> {
    do {
      this.listingDirty = false
      await this.withPreparedListing(() => {})
    } while (this.listingDirty && this.hosts)
  }

  private async withPreparedListing<T>(
    consume: (listing: MobileDesktopRelayListing | null) => T
  ): Promise<T> {
    for (;;) {
      const hosts = this.hosts
      const attachment = this.attachment
      if (!hosts) {
        return consume(null)
      }
      const generation = this.sourceGeneration
      const observation = await observeEnvironmentStoreReads(
        async () => hosts.list(),
        environmentStoreWriteCount
      )
      if (
        attachment !== this.attachment ||
        generation !== this.sourceGeneration ||
        !observation.current
      ) {
        continue
      }
      this.lastListing = observation.value
      this.syncListing(hosts, observation.value)
      return consume(observation.value)
    }
  }

  private retire(entry: ServerEntry): void {
    this.servers.delete(entry.environmentId)
    this.reads.forget(entry.environmentId)
    entry.watchSetup = null
    entry.watch?.close()
    this.revision.bump()
  }

  private syncListing(hosts: MobileDesktopRelayHosts, listing: MobileDesktopRelayListing): void {
    const fences = new Map(
      listing.environments.map((environment) => [environment.id, relayHostFence(environment)])
    )
    const replaced = new Map<string, ServerEntry>()
    for (const [environmentId, entry] of this.servers) {
      if (fences.get(environmentId) !== entry.fence) {
        replaced.set(environmentId, entry)
        this.retire(entry)
      }
    }
    const shown = new Map(
      describeRelayHostListing(listing).map((host) => [host.environmentId, host])
    )
    const displayed = JSON.stringify(
      describePairedServerHosts({
        ...listing,
        hostLabelOverrides: this.options.hostLabelOverrides()
      })
    )
    if (displayed !== this.displayedHosts) {
      this.displayedHosts = displayed
      this.revision.bump()
    }
    for (const [environmentId, host] of shown) {
      if (!this.servers.has(environmentId)) {
        this.servers.set(environmentId, newPairedServerEntry(host, replaced.get(environmentId)))
        this.revision.bump()
      }
    }
    for (const entry of this.servers.values()) {
      const inContact = shown.get(entry.environmentId)?.health === 'available'
      if (inContact !== entry.inContact) {
        entry.inContact = inContact
        entry.contactGeneration++
        entry.confirmed = false
        entry.catalogStale ||= inContact
        this.revision.bump()
        if (inContact && entry.fetched !== null) {
          entry.refreshAgain ||= entry.refreshing !== null
          void this.refresh(entry.environmentId)
        }
      }
      if (inContact && !entry.watch?.current() && !entry.watchSetup) {
        entry.watch?.close()
        entry.watch = null
        watchPairedServerRows(hosts, entry, {
          attachment: () => this.attachment,
          current: (candidate) => this.servers.get(candidate.environmentId) === candidate,
          refresh: (id) => this.refresh(id),
          lost: (candidate) => this.watchGaps.set(candidate, {})
        })
      } else if (!inContact) {
        this.reads.loseContact(entry.environmentId)
        entry.watchSetup = null
        entry.watch?.close()
        entry.watch = null
      }
    }
  }

  readonly rowsInContact = (id: string) => this.servers.get(id)?.confirmed === true

  onRowsPublished(listener: ServerRowsListener): () => void {
    this.rowListeners.add(listener)
    return () => this.rowListeners.delete(listener)
  }

  /** Fetches now, or joins the fetch in flight; settles once a fetch stores rows or the last one ends. */
  refresh(environmentId: string): Promise<RowsRefresh | undefined> {
    const entry = this.servers.get(environmentId)
    if (!entry || !this.hosts) {
      return Promise.resolve(undefined)
    }
    entry.published ??= Promise.withResolvers()
    entry.refreshing ??= this.fetchUntilCurrent(this.hosts, entry).finally(() => {
      entry.refreshing = null
      publishRefresh(entry, false)
    })
    return entry.published.promise
  }

  cached(environmentId: string, fence: string): FetchedServerWorktreeRows | null {
    const entry = this.servers.get(environmentId)
    return entry?.fence === fence ? entry.fetched : null
  }

  private snapshotFromListing(listing: MobileDesktopRelayListing | null): PairedServerRowsSnapshot {
    return listing
      ? pairedServerRowsSnapshot(
          listing,
          this.servers.values(),
          this.revision.value,
          this.options.hostLabelOverrides()
        )
      : { revision: this.revision.value, servers: [] }
  }

  /** Each server's catalog as last fetched, kept like its rows while it is out of contact. */
  catalogs(): PairedServerCatalog[] {
    return [...this.servers.values()].flatMap((entry) => entry.catalog ?? [])
  }

  searchRowsCurrent(environmentId: string, fence: string): boolean {
    const entry = this.servers.get(environmentId)
    return (
      entry?.fence === fence &&
      entry.inContact &&
      entry.confirmed &&
      !entry.refreshAgain &&
      !this.watchGaps.has(entry)
    )
  }

  /** A retained catalog or a read that predates a change cannot justify clearing shared filters. */
  workspaceSearchServers() {
    const listed = !this.listingDirty && !this.refreshListing
    type Rows = { rows: WorkspaceSearchServer['rows'] }
    const publishedRows = (entry: Rows | { fetched: Rows | null }) =>
      'fetched' in entry ? (entry.fetched?.rows ?? null) : entry.rows
    return [...this.servers.values()].flatMap<WorkspaceSearchServer>((entry) =>
      listed &&
      entry.inContact &&
      entry.confirmed &&
      entry.catalog &&
      !entry.catalogStale &&
      !entry.refreshing &&
      !entry.refreshAgain &&
      !this.watchGaps.has(entry) &&
      entry.watch?.current() !== false
        ? [{ hostId: entry.catalog.hostId, catalog: entry.catalog, rows: publishedRows(entry) }]
        : entry.catalog || entry.inContact
          ? [
              {
                hostId: toRuntimeExecutionHostId(entry.environmentId),
                catalog:
                  entry.inContact && (entry.catalogStale || this.readingCatalog.has(entry))
                    ? null
                    : entry.catalog,
                rows: null,
                ...(entry.inContact && { rowsPending: true as const })
              }
            ]
          : []
    )
  }

  workspaceSearchFeedRows() {
    return this.snapshotFromListing(this.lastListing).servers
  }

  private unconfirm(entry: ServerEntry): void {
    if (entry.confirmed) {
      entry.confirmed = false
      this.revision.bump()
    }
  }

  private async fetchUntilCurrent(hosts: MobileDesktopRelayHosts, entry: ServerEntry) {
    do {
      entry.refreshAgain = false
      const id = entry.environmentId
      const previous = entry.fetched?.rows
      const stored = await this.fetch(hosts, entry)
      if (previous && this.servers.get(id) === entry && (stored || entry.inContact)) {
        const current = stored ? (entry.fetched?.rows ?? null) : null
        for (const listener of this.rowListeners) {
          listener(id, entry.fence, previous, current)
        }
      }
      // A failed fetch with another queued leaves its joiners waiting on that one.
      if (stored || !entry.refreshAgain) {
        publishRefresh(entry, stored)
      }
    } while (entry.refreshAgain && this.servers.get(entry.environmentId) === entry)
  }

  private async fetch(hosts: MobileDesktopRelayHosts, entry: ServerEntry): Promise<boolean> {
    const gap = this.watchGaps.get(entry)
    if (entry.catalogStale) {
      this.readingCatalog.add(entry)
    }
    const stored = await fetchPairedServerEntry({
      hosts,
      reads: this.reads,
      entry,
      isCurrent: (candidate) => this.servers.get(candidate.environmentId) === candidate,
      bumpRevision: () => this.revision.bump(),
      unconfirm: (candidate) => this.unconfirm(candidate)
    })
    this.readingCatalog.delete(entry)
    if (stored && this.watchGaps.get(entry) === gap) {
      this.watchGaps.delete(entry)
    }
    return stored
  }
}
