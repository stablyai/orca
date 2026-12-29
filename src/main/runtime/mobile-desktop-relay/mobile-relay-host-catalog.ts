import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type {
  MobileRelayHostsListResult,
  MobileRelayServerWorktreeRow,
  MobileRelayHostWorktreesResult
} from '../../../shared/remote-runtime/relay/mobile-relay-hosts-contract'
import {
  finalizeRelayedWorktreesResult,
  relayRowStamper,
  type MobileRelayRecipeEnvironmentLookup
} from './mobile-relay-row-stamping'
import { getPairedDeviceIdsByEnvironment } from '#shared/workspace-view/workspace-creator-visibility'
import { getWorkspaceSessionTabActivityIds } from '#shared/workspace-session/workspace-session-tab-activity'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import { worktreeIdentityKey } from '../../../shared/worktree/id'
import {
  announceRowChanges,
  hasWithdrawnChatIcons,
  refreshRelayedRows,
  type ServerRowsMode,
  type ServerWorktreeRows
} from './mobile-relay-host-rows-reads'
import { normalizePairedServerRow } from '../../../shared/sidebar-list/feed-facts/paired-server-rows'
import type {
  MobileDesktopRelayHosts,
  MobileDesktopRelayListing
} from './mobile-desktop-relay-hosts'
import {
  describeRelayHost,
  describeRelayHostListing,
  describeRelayHosts,
  relayHostFence,
  toMobileRelayHost,
  type DescribedRelayHost
} from './mobile-relay-host-descriptions'
import type { RelayHostRowsAnnouncer, RelayPhoneReader } from './mobile-relay-host-rows-announcer'
import {
  RelayHostListAnnouncer,
  type RelayHostListAnnouncerSources
} from './mobile-relay-host-list-announcer'
import {
  isPendingVmCheckout,
  type PendingVmCheckoutIndex
} from '../../../shared/remote-runtime/ephemeral-vm-store/pending-vm-checkouts'
import type { PairedServerCatalog } from '../../../shared/sidebar-list/catalog/sidebar-project-catalog'
import { newerServerRows } from './on-demand-server-worktree-rows'
import {
  MobileRelayServerProjectCatalogs,
  withinFetchBound
} from './mobile-relay-server-project-catalogs'
import type { MobileRelayAsleepRuntimesLookup } from './asleep-recipe-worktree-rows'

export type { MobileRelayAsleepRuntimesLookup, MobileRelayRecipeEnvironmentLookup }

export type { ServerRowsMode, ServerWorktreeRows } from './mobile-relay-host-rows-reads'

export type WorkspaceSearchServer = {
  hostId: ExecutionHostId
  catalog: PairedServerCatalog | null
  rows: readonly MobileRelayServerWorktreeRow[] | null
  /** Null rows from a connected server whose next read can list new ones; never set while offline. */
  rowsPending?: true
}

// The relay can publish the fetch time together with the rows or keep it in
// the corresponding exact/coarse slot. Only a fetch after the change qualifies.
type SearchRows = NonNullable<WorkspaceSearchServer['rows']>

function confirmedSearchRows(
  publication: SearchRows | { rows: SearchRows; sentAt: number } | null,
  slots: ServerWorktreeRows & {
    sentAt?: (environmentId: string, fence: string, mode?: ServerRowsMode) => number | null
  },
  host: DescribedRelayHost,
  fence: string,
  changed: number | null | undefined,
  newest = true
): SearchRows | null {
  if (!publication || (changed == null && host.rowChanges === true)) {
    return null
  }
  const sent =
    'rows' in publication
      ? publication.sentAt
      : Math.max(
          slots.sentAt?.(host.environmentId, fence) ?? -1,
          newest ? (slots.sentAt?.(host.environmentId, fence, 'coarse') ?? -1) : -1
        )
  if (
    (changed != null && sent <= changed) ||
    slots.searchRowsCurrent?.(host.environmentId, fence, sent) === false
  ) {
    return null
  }
  return 'rows' in publication ? publication.rows : publication
}

/** A paired server's workspace as the plugin host's active-workspace context needs it. */
export type PairedWorkspaceContext = {
  worktreeId: string
  path: string
  branch: string
  displayName: string
}

/** Reuse quiet rows briefly after receipt (spans a phone's 3 s signal floor + RTT); watched changes still invalidate via sentAt > quietSince. */
export const RELAYED_ROWS_REUSE_MS = 6_000

/** Below a plugin's 2 s readContext poll; a miss answers null instead of holding the call. */
export const PAIRED_WORKSPACE_CONTEXT_FETCH_TIMEOUT_MS = 1_500
/** A workspace the server does not list must not turn every poll into a worktree.ps. */
export const PAIRED_WORKSPACE_CONTEXT_MISS_REFETCH_MS = 10_000

/** Desktop-known health and workspace rows remain listable for offline/old servers; never inspect relayed replies. */
export class MobileRelayHostCatalog {
  private serverCatalogs: MobileRelayServerProjectCatalogs | null = null

  constructor(
    private readonly options: {
      hosts: MobileDesktopRelayHosts
      serverRows: ServerWorktreeRows
      hostLabelOverrides: () => ReadonlyMap<ExecutionHostId, string>
      getWorkspaceSession: (hostId: ExecutionHostId) => WorkspaceSessionState | null
      recipeEnvironmentsFor?: MobileRelayRecipeEnvironmentLookup
      asleepRuntimesFor?: MobileRelayAsleepRuntimesLookup
      repoNameFor?: (repoId: string) => string | undefined
      /** VM checkouts a desktop create has not adopted yet; the phone must not list them. */
      pendingVmCheckouts?: () => PendingVmCheckoutIndex
      now?: () => number
    }
  ) {}

  private readonly contextMissFetchedAt = new Map<string, number>()

  /**
   * The focused workspace on a paired server, from the rows the desktop already holds. Only a
   * cache miss on a reachable server fetches, bounded and at most once per miss window; anything
   * else answers null so the caller never waits on an unreachable host.
   */
  async workspaceContext(
    hostId: ExecutionHostId,
    worktreeId: string
  ): Promise<PairedWorkspaceContext | null> {
    const parsed = parseExecutionHostId(hostId)
    if (parsed?.kind !== 'runtime') {
      return null
    }
    const { environmentId } = parsed
    const initialListing = await this.options.hosts.list()
    await this.options.serverRows.sync(initialListing)
    const cached = this.cachedWorkspaceContext(initialListing, hostId, environmentId, worktreeId)
    if (cached !== undefined && cached !== null) {
      return cached
    }
    const host = describeRelayHost(initialListing, environmentId)
    if (host?.health !== 'available') {
      return null
    }
    const now = (this.options.now ?? Date.now)()
    const missKey = `${environmentId}\0${relayHostFence(host.identity)}\0${worktreeId}`
    const lastFetch = this.contextMissFetchedAt.get(missKey)
    if (lastFetch !== undefined && now - lastFetch < PAIRED_WORKSPACE_CONTEXT_MISS_REFETCH_MS) {
      return null
    }
    if (this.contextMissFetchedAt.size >= 64) {
      this.contextMissFetchedAt.clear()
    }
    this.contextMissFetchedAt.set(missKey, now)
    const refreshed = await withinFetchBound(
      refreshRelayedRows(this.options, this.rowsAnnouncer, host, 'context'),
      PAIRED_WORKSPACE_CONTEXT_FETCH_TIMEOUT_MS
    )
    const postListing = refreshed ?? (await this.options.hosts.list())
    const fetched =
      this.cachedWorkspaceContext(postListing, hostId, environmentId, worktreeId) ?? null
    if (fetched) {
      this.contextMissFetchedAt.delete(missKey)
    }
    return fetched
  }

  /** undefined: no rows under the current pairing; null: rows hold no such workspace. */
  private cachedWorkspaceContext(
    listing: MobileDesktopRelayListing,
    hostId: ExecutionHostId,
    environmentId: string,
    worktreeId: string
  ): PairedWorkspaceContext | null | undefined {
    const current = listing.environments.find((environment) => environment.id === environmentId)
    const fence = current ? relayHostFence(current) : null
    const { serverRows } = this.options
    // Path, branch and name are never coarsened, so either mode's rows answer; the newer fetch wins.
    const rows = fence !== null ? newerServerRows(serverRows, environmentId, fence)?.rows : null
    if (!rows) {
      return undefined
    }
    const key = worktreeIdentityKey(worktreeId)
    const pending = this.options.pendingVmCheckouts?.()
    for (const raw of rows) {
      if (raw.removing === true || (pending && isPendingVmCheckout(pending, raw))) {
        continue
      }
      const row = normalizePairedServerRow(hostId, raw)
      if (row && (row.worktreeId === worktreeId || worktreeIdentityKey(row.worktreeId) === key)) {
        const displayName = [row.displayName, row.path].find((label) => label.trim().length > 0)
        return {
          worktreeId: row.worktreeId,
          path: row.path,
          branch: row.branch,
          displayName: displayName?.trim() ?? ''
        }
      }
    }
    return null
  }

  private announcer: RelayHostListAnnouncer | null = null

  async list(reader?: RelayPhoneReader): Promise<MobileRelayHostsListResult> {
    const result = await this.describe()
    this.announcer?.listed(result, reader)
    return result
  }

  /** Whether a phone can reach this server through the desktop now, without announcing a list. */
  async relayReady(hostId: ExecutionHostId): Promise<boolean> {
    return (await this.describe()).hosts.some(
      (host) => host.hostId === hostId && host.relay === 'ready'
    )
  }

  /** Calls `changed` whenever list() would answer differently, so phones need not poll it. */
  publishListChanges(sources: RelayHostListAnnouncerSources): () => void {
    const announcer = new RelayHostListAnnouncer(
      this.options.hosts,
      async () => await this.describe(),
      sources
    )
    this.announcer = announcer
    return () => {
      announcer.dispose()
      if (this.announcer === announcer) {
        this.announcer = null
      }
    }
  }

  private async describe(): Promise<MobileRelayHostsListResult> {
    const hosts = await describeRelayHosts(this.options.hosts, this.options.hostLabelOverrides())
    return {
      hosts: hosts.map((host) => {
        if (host.health !== 'available') {
          this.options.serverRows.reads?.loseContact(host.environmentId)
        }
        return toMobileRelayHost(host)
      })
    }
  }

  private rowsAnnouncer: RelayHostRowsAnnouncer | null = null

  /** Calls `changed` when a server a connected phone read has new agent rows, so phones need not poll them. */
  publishRowChanges(changed: (hostId: `runtime:${string}`) => void): () => void {
    const { announcer, dispose } = announceRowChanges(this.options, changed)
    this.rowsAnnouncer = announcer
    return dispose
  }

  /** Releases all server row watches held by a phone connection that navigated away from row views. */
  releaseRowHolds(connectionId: string): void {
    this.rowsAnnouncer?.release(connectionId)
  }

  /** Resolve pairings once, then read the current publication synchronously with the UI write. */
  async workspaceSearchServers() {
    const listing = await this.options.hosts.list()
    const hosts = describeRelayHostListing(listing)
    const devices = getPairedDeviceIdsByEnvironment(
      listing.environments,
      listing.statusByEnvironmentId
    )
    return (): WorkspaceSearchServer[] =>
      hosts.flatMap<WorkspaceSearchServer>((host) => {
        const { hostId, environmentId } = host
        const fence = relayHostFence(host.identity)
        if (host.health !== 'available') {
          this.options.serverRows.invalidateSearchRows?.(environmentId)
          // An offline copy still supplies inherited groups to later hosts.
          // It contributes no searchable rows, including empty headings.
          const catalog = this.serverCatalogs?.retained(environmentId, fence)
          return catalog ? [{ hostId, catalog, rows: null }] : []
        }
        const { serverRows } = this.options
        const tooLarge = serverRows.tooLarge?.(environmentId, listing) === true
        const rows = tooLarge
          ? null
          : confirmedSearchRows(
              newerServerRows(serverRows, environmentId, fence),
              serverRows,
              host,
              fence,
              this.rowsAnnouncer?.quietSince(host)
            )
        return [
          {
            hostId,
            rows:
              rows?.map(
                relayRowStamper(
                  environmentId,
                  devices,
                  new Set(
                    [
                      ...getWorkspaceSessionTabActivityIds(this.options.getWorkspaceSession(hostId))
                    ].map(worktreeIdentityKey)
                  ),
                  undefined
                )
              ) ?? null,
            catalog: this.serverCatalogs?.confirmed(environmentId, fence) ?? null,
            // The phone lists no rows for a server too large for one reply, so none can arrive.
            ...(!rows && !tooLarge && { rowsPending: true as const })
          }
        ]
      })
  }

  /** Paired servers' project catalogs for windowless/startup mobileRelay.projectSections reads. */
  projectCatalogs(
    onCatalogsChanged?: () => void,
    unconfirmedHosts?: Set<string>
  ): Promise<PairedServerCatalog[]> {
    const { hosts, hostLabelOverrides, now } = this.options
    this.serverCatalogs ??= new MobileRelayServerProjectCatalogs(hosts, hostLabelOverrides, now)
    return this.serverCatalogs.read(onCatalogsChanged, unconfirmedHosts)
  }

  /** Pause windowless paired-server catalog watches while a live desktop window owns project sections. */
  pauseProjectCatalogs(): void {
    this.serverCatalogs?.pause()
  }

  /** Dispose windowless paired-server catalog watches and listeners on host replacement or shutdown. */
  disposeProjectCatalogs(): void {
    this.serverCatalogs?.dispose()
    this.serverCatalogs = null
  }

  /**
   * Rows whose fetch was sent after the ready watch last heard a change, within one read floor, are
   * reused: a change the server is still coalescing goes unheard, but its notice makes readers re-read.
   */
  private rowsStillCurrent(host: DescribedRelayHost, mode: ServerRowsMode): boolean {
    const quietSince = this.rowsAnnouncer?.quietSince(host) ?? null
    const fence = relayHostFence(host.identity)
    const cached = this.options.serverRows.cached(host.environmentId, fence, mode)
    return (
      quietSince !== null &&
      cached !== null &&
      cached.sentAt > quietSince &&
      this.options.serverRows.rowsInContact?.(host.environmentId, cached.rows) !== false &&
      performance.now() - cached.receivedAt < RELAYED_ROWS_REUSE_MS
    )
  }

  private invalidateUnavailableRows(
    host: DescribedRelayHost | undefined,
    environmentId: string
  ): void {
    if (host?.health !== 'available') {
      this.options.serverRows.invalidateSearchRows?.(environmentId)
    }
  }

  /** `by` is the phone connection reading, so the server stays watched for it. */
  async worktrees(
    hostId: string,
    by?: RelayPhoneReader,
    options?: { coarseActivity?: true; retryTooLarge?: true }
  ): Promise<MobileRelayHostWorktreesResult> {
    const parsed = parseExecutionHostId(hostId)
    if (parsed?.kind !== 'runtime') {
      return { worktrees: null }
    }
    // One host listing serves sync and host lookup; re-pairing since status publication must fetch under the new identity.
    const initialListing = await this.options.hosts.list()
    await this.options.serverRows.sync(initialListing)
    const host = describeRelayHost(initialListing, parsed.environmentId)
    this.invalidateUnavailableRows(host, parsed.environmentId)
    if (!host) {
      return { worktrees: null }
    }
    const snapshotPoll = options?.coarseActivity === true
    let postListing = initialListing
    if (host.health === 'available') {
      this.rowsAnnouncer?.hold(host, by, !snapshotPoll)
      this.rowsAnnouncer?.refreshStarted(host.environmentId)
    }
    // Why: a server that announces row changes also answers coarse row deltas (both shipped before it), so
    // its snapshot polls skip the full list. Beside a phone reading exact rows, or while exact rows are
    // current, they read those, coarsened below, so one fetch per notice serves both kinds of phone.
    const exactBeside =
      this.rowsAnnouncer?.heldByPlainReader(host) || this.rowsStillCurrent(host, 'exact')
    const mode: ServerRowsMode =
      snapshotPoll && host.rowChanges === true && !exactBeside ? 'coarse' : 'exact'
    const fence = relayHostFence(host.identity)
    // A watch can survive a brief health failure, but a fresh read must confirm withdrawn icons.
    const heldRows = () =>
      snapshotPoll
        ? newerServerRows(this.options.serverRows, host.environmentId, fence)
        : this.options.serverRows.cached(host.environmentId, fence)
    if (
      host.health === 'available' &&
      (!this.rowsStillCurrent(host, mode) || hasWithdrawnChatIcons(heldRows()?.rows ?? null))
    ) {
      const refreshedListing = await refreshRelayedRows(
        this.options,
        this.rowsAnnouncer,
        host,
        mode,
        options?.retryTooLarge
      )
      postListing = refreshedListing ?? (await this.options.hosts.list())
    }
    const { environments, statusByEnvironmentId } = postListing
    const current = environments.find((environment) => environment.id === host.environmentId)
    if (!current || relayHostFence(current) !== fence) {
      return { worktrees: null }
    }
    const postHost =
      postListing === initialListing ? host : describeRelayHost(postListing, host.environmentId)
    this.invalidateUnavailableRows(postHost, host.environmentId)
    const tooLarge = this.options.serverRows.tooLarge?.(host.environmentId, postListing) === true
    const cached = tooLarge ? null : heldRows()
    const statusEntry = statusByEnvironmentId.get(host.environmentId)
    // Match applyEphemeralVmHostLifecycles: only a verified or blocked ready answer counts; failed probes do not.
    const availableCheckedAt =
      (postHost?.health === 'available' ||
        (postHost?.health === 'blocked' && statusEntry?.snapshot?.transport === 'ready')) &&
      (statusEntry?.status != null || statusEntry?.snapshot?.verification === 'blocked')
        ? statusEntry.checkedAt
        : null
    // A close, disconnect, change or newer read during the metadata wait undoes the confirmation.
    const confirmed = (): boolean =>
      postHost?.health === 'available' &&
      newerServerRows(this.options.serverRows, host.environmentId, fence) === cached &&
      confirmedSearchRows(
        cached,
        this.options.serverRows,
        postHost,
        fence,
        this.rowsAnnouncer?.quietSince(postHost),
        snapshotPoll
      ) !== null
    const confirmedBefore = confirmed()
    const result = await finalizeRelayedWorktreesResult(this.options, {
      environment: current,
      hostId: host.hostId,
      rowsAnnouncer: this.rowsAnnouncer,
      cached,
      available:
        postHost?.health === 'available' &&
        this.options.serverRows.rowsInContact?.(host.environmentId, cached?.rows ?? null) !== false,
      tooLarge,
      availableCheckedAt,
      coarseActivity: snapshotPoll,
      statusByEnvironmentId
    })
    return !(confirmedBefore && confirmed()) && result.worktrees !== null
      ? { ...result, unconfirmedForSearch: true }
      : result
  }
}
