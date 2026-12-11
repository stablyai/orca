import { observeEnvironmentStoreReads } from '../../../../shared/remote-runtime/host-store/runtime-environment-store-read-observation'
import {
  newPairedServerEntry,
  refreshInContactPairedServers,
  syncPairedServerFallbackTimer,
  type ServerEntry
} from './paired-server-rows-state'
import { pairedServerRowsSnapshot } from './paired-server-rows-snapshot'
import { watchPairedServerRows } from './paired-server-rows-watch'
import { ProducerRevision } from '../producer-revision'
import { environmentStoreWriteCount } from '../../../../shared/remote-runtime/host-store/runtime-environment-store-worker-client'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { describePairedServerHosts } from '../../../../shared/remote-runtime/host-catalog/paired-server-hosts'
import type { MobileRelayServerWorktreeRow } from '../../../../shared/remote-runtime/relay/mobile-relay-hosts-contract'
import type { PairedServerRowsSnapshot } from '../../../../shared/sidebar-list/feed-facts/paired-server-rows'
import type {
  MobileDesktopRelayListing,
  MobileDesktopRelayHosts
} from '../../mobile-desktop-relay/mobile-desktop-relay-hosts'
import {
  describeRelayHostListing,
  relayHostFence
} from '../../mobile-desktop-relay/mobile-relay-host-descriptions'
import type { ServerWorktreeRows } from '../../mobile-desktop-relay/mobile-relay-host-catalog'
import { ServerReadsInParts } from '../../mobile-desktop-relay/server-reads-in-parts'
import { fetchPairedServerEntry } from './paired-server-rows-fetch'
import type { PairedServerCatalog } from '../../../../shared/sidebar-list/catalog/sidebar-project-catalog'

// Owner-approved fallback for changes a server announces no event for (status-only, older servers).
export const FALLBACK_REFRESH_MS = 30_000

/** Cache paired-server rows without a window; refresh on contact/events/reads and every 30s while visible. Contact gaps make rows unverifiable until a post-gap fetch; only removal/re-pair drops them. */
export class PairedServerRowsProducer implements ServerWorktreeRows {
  private readonly servers = new Map<string, ServerEntry>()
  private hosts: MobileDesktopRelayHosts | null = null
  readonly reads = new ServerReadsInParts()
  private attachment: object | null = null
  private sourceGeneration = 0
  private detachHosts: (() => void) | null = null
  private refreshListing: Promise<void> | null = null
  private listingDirty = false
  private displayedHosts = ''
  private fallbackTimer: ReturnType<typeof setInterval> | null = null
  readonly revision = new ProducerRevision()

  constructor(
    private readonly options: {
      hasDemand: () => boolean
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
        this.syncFallbackTimer()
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
        this.syncFallbackTimer()
      }
      changed()
    })
    const stopCatalog = hosts.onCatalogChanged?.(changed)
    const detach = (): void => {
      if (this.attachment !== attachment) {
        return
      }
      this.attachment = null
      this.hosts = null
      this.detachHosts = null
      this.sourceGeneration++
      this.syncFallbackTimer()
      stopStatus()
      stopRetired()
      stopCatalog?.()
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
    for (const [environmentId, entry] of this.servers) {
      if (fences.get(environmentId) !== entry.fence) {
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
    for (const host of shown.values()) {
      if (!this.servers.has(host.environmentId)) {
        this.servers.set(
          host.environmentId,
          newPairedServerEntry(host.environmentId, relayHostFence(host.identity), host.identity)
        )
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
        if (inContact && entry.rows !== null) {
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
          refresh: (id) => this.refresh(id)
        })
      } else if (!inContact) {
        entry.watchSetup = null
        entry.watch?.close()
        entry.watch = null
      }
    }
    this.syncFallbackTimer()
  }

  private syncFallbackTimer(): void {
    const start = () => setInterval(this.onFallbackTick, FALLBACK_REFRESH_MS)
    this.fallbackTimer = syncPairedServerFallbackTimer(
      this.fallbackTimer,
      this.attachment !== null,
      this.servers,
      start
    )
  }

  private onFallbackTick = (): void =>
    refreshInContactPairedServers(
      this.servers,
      this.options.hasDemand,
      (id) => void this.refresh(id)
    )

  /** Fetches now, or joins the fetch in flight. */
  refresh(environmentId: string): Promise<void> {
    const entry = this.servers.get(environmentId)
    if (!entry || !this.hosts) {
      return Promise.resolve()
    }
    entry.refreshing ??= this.fetchUntilCurrent(this.hosts, entry).finally(() => {
      entry.refreshing = null
    })
    return entry.refreshing
  }

  /** The server's raw rows as last fetched under this pairing; null when none were. */
  rows = (id: string, fence: string): readonly MobileRelayServerWorktreeRow[] | null =>
    this.servers.get(id)?.fence === fence ? this.servers.get(id)!.rows : null

  sentAt = (id: string, fence: string): number | null =>
    this.servers.get(id)?.fence === fence ? this.servers.get(id)!.rowsSentAt : null

  private snapshotFromListing(listing: MobileDesktopRelayListing | null): PairedServerRowsSnapshot {
    if (!listing) {
      return { revision: this.revision.value, servers: [] }
    }
    return pairedServerRowsSnapshot(
      listing,
      this.servers.values(),
      this.revision.value,
      this.options.hostLabelOverrides()
    )
  }

  /** Each server's catalog as last fetched, kept like its rows while it is out of contact. */
  catalogs(): PairedServerCatalog[] {
    return [...this.servers.values()].flatMap((entry) => entry.catalog ?? [])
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
      await this.fetch(hosts, entry)
    } while (entry.refreshAgain && this.servers.get(entry.environmentId) === entry)
  }

  private async fetch(hosts: MobileDesktopRelayHosts, entry: ServerEntry): Promise<void> {
    const { contactGeneration } = entry
    const { fetched, catalog, readCatalog } = await fetchPairedServerEntry(hosts, this.reads, entry)
    // Discard replies from pairings replaced or removed while fetching.
    if (this.servers.get(entry.environmentId) !== entry) {
      return
    }
    if (catalog) {
      entry.catalog = catalog
      this.revision.bump()
    } else if (readCatalog) {
      entry.catalogStale = true
    }
    if (!fetched) {
      this.unconfirm(entry)
      return
    }
    entry.rows = fetched.rows
    entry.rowsSentAt = fetched.sentAt
    // An answer from before a contact gap may keep its rows, but cannot vouch for them now.
    entry.confirmed = entry.inContact && entry.contactGeneration === contactGeneration
    // Every answer moves the revision: rows carry activity that changes without a catalog event.
    this.revision.bump()
  }
}
