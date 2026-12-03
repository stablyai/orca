import type { RecipeEnvironmentDescription } from '../../../shared/remote-runtime/ephemeral-vm-recipes/recipe-host-removal'
import {
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type {
  MobileRelayHostsListResult,
  MobileRelayHostWorktreesResult,
  MobileRelayServerWorktreeRow
} from '../../../shared/remote-runtime/relay/mobile-relay-hosts-contract'
import { getPairedDeviceIdsByEnvironment } from '../../../shared/workspace-view/workspace-creator-visibility'
import { relayRowStamper } from './mobile-relay-row-stamping'
import { coarsenRelayedWorktreePsRows } from '../rpc/workspace-client-views/worktree-ps-coarse-activity'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import { getWorkspaceSessionTabActivityIds } from '../../../shared/workspace-session/workspace-session-tab-activity'
import { worktreeIdentityKey } from '../../../shared/worktree/id'
import { announceRowChanges, refreshRelayedRows } from './mobile-relay-host-rows-reads'
import type { ServerReadsInParts } from './server-reads-in-parts'
import { canonicalWorktreeIdentity } from '../../../shared/worktree/identity'
import { PairedWorktreeIndex } from './paired-worktree-index'
import { SERVER_FETCH_TIMEOUT_MS, withinFetchBound } from './server-worktree-fetch'
import { resolvePairedWorktreeId, type PairedWorktreeResolution } from './paired-worktree-lookup'
import { normalizePairedServerRow } from '../../../shared/sidebar-list/feed-facts/paired-server-rows'
import type {
  MobileDesktopRelayHosts,
  MobileDesktopRelayListing
} from './mobile-desktop-relay-hosts'
import {
  describeRelayHost,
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

export type MobileRelayRecipeEnvironmentLookup = (
  hostId: string
) => ReadonlyMap<string, RecipeEnvironmentDescription>

/** Exact rows as the server lists them, or its coarse snapshot rows read as row deltas. */
export type ServerRowsMode = 'exact' | 'coarse'

/** Sidebar live rows or per-phone-request fetches, always read as the desktop. Mode defaults to exact. */
export type ServerWorktreeRows = {
  sync: (listing?: MobileDesktopRelayListing) => void | Promise<void>
  /** Fetch now or join the in-flight fetch; may return the post-fetch host listing it verified. */
  refresh: (
    environmentId: string,
    host?: DescribedRelayHost,
    mode?: ServerRowsMode,
    retryTooLarge?: boolean
  ) => Promise<MobileDesktopRelayListing | void>
  /** The server's rows did not fit one reply in this listing's epoch of it. */
  tooLarge?: (environmentId: string, listing: MobileDesktopRelayListing) => boolean
  /** Last-fetched rows under this pairing; null before a successful fetch. */
  rows: (
    environmentId: string,
    fence: string,
    mode?: ServerRowsMode
  ) => readonly MobileRelayServerWorktreeRow[] | null
  /** When the fetch behind rows() was sent (performance.now()); null when rows() is. */
  sentAt: (environmentId: string, fence: string, mode?: ServerRowsMode) => number | null
  /** Floors and refusals of row reads in parts; absent where rows are never read in parts. */
  readonly reads?: ServerReadsInParts
}

/** A paired server's workspace as the plugin host's active-workspace context needs it. */
export type PairedWorkspaceContext = {
  worktreeId: string
  /** Path-free host-qualified identity, present when the row carries an instance id. */
  identityKey?: string
  path: string
  branch: string
  displayName: string
}

/** The phones' own floor between row reads, so reused rows are never older than a poll's would be. */
export const RELAYED_ROWS_REUSE_MS = 3_000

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
      /** VM checkouts a desktop create has not adopted yet; the phone must not list them. */
      pendingVmCheckouts?: () => PendingVmCheckoutIndex
      now?: () => number
    }
  ) {}

  private readonly contextMissFetchedAt = new Map<string, number>()
  /** Rows the plugin git relay forwards to, keyed by the instance id their identity was built from. */
  private readonly worktreeIndex = new PairedWorktreeIndex()

  /**
   * `pairedWorktreeId` for a caller that cannot wait for an earlier row read — a plugin Git call
   * can arrive before any workspace context was resolved. Only rows a bounded refresh of this call
   * confirmed can answer; a miss is throttled, and only a host the server really does not list
   * answers null.
   */
  async pairedWorktreeIdResolved(
    hostId: ExecutionHostId,
    instanceId: string
  ): Promise<PairedWorktreeResolution | null> {
    const parsed = parseExecutionHostId(hostId)
    return parsed?.kind === 'runtime'
      ? await resolvePairedWorktreeId(
          {
            hosts: this.options.hosts,
            serverRows: this.options.serverRows,
            worktreeIndex: this.worktreeIndex,
            missFetchedAt: this.contextMissFetchedAt,
            ...(this.options.now ? { now: this.options.now } : {})
          },
          parsed.environmentId,
          instanceId
        )
      : null
  }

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
    const refreshedListing = await withinFetchBound(
      this.options.serverRows.refresh(environmentId, host).catch(() => undefined),
      PAIRED_WORKSPACE_CONTEXT_FETCH_TIMEOUT_MS
    )
    const postListing = refreshedListing ?? (await this.options.hosts.list())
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
    const rows = fence !== null ? newerServerRows(serverRows, environmentId, fence) : null
    if (!rows) {
      return undefined
    }
    this.worktreeIndex.note(environmentId, relayHostFence(current), rows)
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
          // The server names its own host `local`; the client-side identity names this pairing.
          ...(row.instanceId
            ? {
                identityKey: canonicalWorktreeIdentity({
                  worktreeId: row.worktreeId,
                  executionHostId: hostId,
                  instanceId: row.instanceId
                })
              }
            : {}),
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
    return {
      hosts: (await describeRelayHosts(this.options.hosts, this.options.hostLabelOverrides())).map(
        toMobileRelayHost
      )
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

  /** Paired servers' project catalogs for windowless/startup mobileRelay.projectSections reads. */
  projectCatalogs(onCatalogsChanged?: () => void): Promise<PairedServerCatalog[]> {
    const { hosts, hostLabelOverrides, now } = this.options
    this.serverCatalogs ??= new MobileRelayServerProjectCatalogs(hosts, hostLabelOverrides, now)
    return this.serverCatalogs.read(onCatalogsChanged)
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
    const sentAt = this.options.serverRows.sentAt(host.environmentId, fence, mode)
    return (
      quietSince !== null &&
      sentAt !== null &&
      sentAt > quietSince &&
      performance.now() - sentAt < RELAYED_ROWS_REUSE_MS
    )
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
    if (!host) {
      return { worktrees: null }
    }
    const snapshotPoll = options?.coarseActivity === true
    let postListing = initialListing
    if (host.health === 'available') {
      this.rowsAnnouncer?.hold(host, by, !snapshotPoll)
    }
    // Why: a server that announces row changes also answers coarse row deltas (both shipped before it), so
    // its snapshot polls skip the full list. Beside a phone reading exact rows, or while exact rows are
    // current, they read those, coarsened below, so one fetch per notice serves both kinds of phone.
    const exactBeside =
      this.rowsAnnouncer?.heldByPlainReader(host) || this.rowsStillCurrent(host, 'exact')
    const mode: ServerRowsMode =
      snapshotPoll && host.rowChanges === true && !exactBeside ? 'coarse' : 'exact'
    if (host.health === 'available' && !this.rowsStillCurrent(host, mode)) {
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
    // The request belongs to the pairing that admitted its fetch. Rows held from before the server
    // outgrew one reply would show agents that no longer update.
    const tooLarge = this.options.serverRows.tooLarge?.(host.environmentId, postListing) === true
    if (!current || relayHostFence(current) !== relayHostFence(host.identity) || tooLarge) {
      return tooLarge ? { worktrees: null, tooLarge } : { worktrees: null }
    }
    const fence = relayHostFence(current)
    // A snapshot poll takes the newer of the exact and coarse rows, so its list never steps back.
    const rows = snapshotPoll
      ? newerServerRows(this.options.serverRows, host.environmentId, fence)
      : this.options.serverRows.rows(host.environmentId, fence)
    if (!current || !rows) {
      return { worktrees: null }
    }
    const desktopDeviceIds = getPairedDeviceIdsByEnvironment([current], statusByEnvironmentId)
    const sessionActivity = new Set(
      [
        ...getWorkspaceSessionTabActivityIds(
          this.options.getWorkspaceSession(toRuntimeExecutionHostId(host.environmentId))
        )
      ].map(worktreeIdentityKey)
    )
    let recipeEnvironments: ReadonlyMap<string, RecipeEnvironmentDescription> | undefined
    try {
      recipeEnvironments = this.options.recipeEnvironmentsFor?.(
        toRuntimeExecutionHostId(host.environmentId)
      )
    } catch {
      // The tag only decorates rows; an unreadable VM store must not blank the phone's list (left undefined).
    }
    const pending = this.options.pendingVmCheckouts?.()
    // Only desktop reads request background-removal support.
    const listed = rows.filter(
      (row) => row.removing !== true && !(pending && isPendingVmCheckout(pending, row))
    )
    return {
      // Why: coarsened before the desktop's stamps so the order is the server's own snapshot order; exact-mode rows stay exact.
      worktrees: (options?.coarseActivity ? coarsenRelayedWorktreePsRows(listed) : listed).map(
        relayRowStamper(host.environmentId, desktopDeviceIds, sessionActivity, recipeEnvironments)
      )
    }
  }
}
