import type { MobileRelayServerWorktreeRow } from '../../../shared/remote-runtime/relay/mobile-relay-hosts-contract'
import type {
  MobileDesktopRelayHosts,
  MobileDesktopRelayListing
} from './mobile-desktop-relay-hosts'
import {
  describeRelayHosts,
  relayHostFence,
  type DescribedRelayHost
} from './mobile-relay-host-descriptions'
import {
  RelayHostRowsAnnouncer,
  type RelayHostRowsSources,
  type RowNoticeGate
} from './mobile-relay-host-rows-announcer'
import { withinFetchBound } from './mobile-relay-server-project-catalogs'
import type { ServerReadsInParts } from './server-reads-in-parts'
import { SERVER_FETCH_TIMEOUT_MS } from './server-worktree-fetch'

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
  /** When the fetch behind rows() landed (performance.now()); falls back to sentAt when absent. */
  receivedAt?: (environmentId: string, fence: string, mode?: ServerRowsMode) => number | null
  /** True when exact and coarse modes keep separate refresh/slot lifecycles. */
  readonly separateModeSlots?: boolean
  /** Settles once one fetch iteration commits rows/tooLarge, or when refresh ends / server retires. */
  afterNextCommit?: (environmentId: string, refresh: Promise<unknown>) => Promise<void>
  /** Floors and refusals of row reads in parts; absent where rows are never read in parts. */
  readonly reads?: ServerReadsInParts
}

type RowReadOptions = { hosts: MobileDesktopRelayHosts; serverRows: ServerWorktreeRows }
type GateEntry = { heardAgain: boolean; mode: ServerRowsMode }
type PendingPhoneRefresh = { suppressed: boolean }
type RowReadCoordinator = {
  readonly gateWaiting: Map<string, GateEntry>
  readonly pendingPhoneRefreshes: Map<string, PendingPhoneRefresh>
}

const coordinators = new WeakMap<RelayHostRowsAnnouncer, RowReadCoordinator>()

function coordinatorFor(announcer: RelayHostRowsAnnouncer): RowReadCoordinator {
  let state = coordinators.get(announcer)
  if (!state) {
    state = { gateWaiting: new Map(), pendingPhoneRefreshes: new Map() }
    coordinators.set(announcer, state)
  }
  return state
}

function waitForCommit(
  serverRows: Pick<ServerWorktreeRows, 'reads' | 'afterNextCommit'>,
  environmentId: string,
  refresh: Promise<unknown>
): Promise<void> {
  if (serverRows.afterNextCommit) {
    return serverRows.afterNextCommit(environmentId, refresh)
  }
  const settled = refresh.then(
    () => undefined,
    () => undefined
  )
  return serverRows.reads?.afterNextFetch
    ? Promise.race([serverRows.reads.afterNextFetch(environmentId, settled), settled])
    : settled
}

/**
 * Refreshes a server's rows for a phone's read. While a read waits out its floor, the rows held
 * answer at once; the read still runs after the floor and announces once it commits.
 */
export async function refreshRelayedRows(
  {
    hosts,
    serverRows
  }: Pick<RowReadOptions, 'serverRows'> & Partial<Pick<RowReadOptions, 'hosts'>>,
  announcer: RelayHostRowsAnnouncer | null,
  host: DescribedRelayHost,
  mode: ServerRowsMode,
  initialListing: MobileDesktopRelayListing,
  retryTooLarge?: boolean
): Promise<MobileDesktopRelayListing | void> {
  const fence = relayHostFence(host.identity)
  const beforeSentAt = serverRows.sentAt?.(host.environmentId, fence, mode) ?? null
  const beforeTooLarge = serverRows.tooLarge?.(host.environmentId, initialListing) === true
  const deferred = serverRows.reads?.deferred(host.environmentId) === true
  let settled = false
  const rawRefreshing = serverRows.refresh(host.environmentId, host, mode, retryTooLarge)
  const refreshing = rawRefreshing.finally(() => {
    settled = true
  })
  const watchBackground = (): void => {
    void rawRefreshing.catch(() => undefined)
    void refreshing.catch(() => undefined)
    if (!announcer) {
      return
    }
    const { gateWaiting, pendingPhoneRefreshes } = coordinatorFor(announcer)
    const gate = gateWaiting.get(host.environmentId)
    if (gate && (!serverRows.separateModeSlots || gate.mode === mode)) {
      return
    }
    const key = serverRows.separateModeSlots
      ? `${host.environmentId}\0${fence}\0${mode}`
      : `${host.environmentId}\0${fence}`
    if (pendingPhoneRefreshes.has(key)) {
      return
    }
    const entry: PendingPhoneRefresh = { suppressed: false }
    pendingPhoneRefreshes.set(key, entry)
    void waitForCommit(serverRows, host.environmentId, rawRefreshing)
      .then(async () => {
        if (pendingPhoneRefreshes.get(key) === entry) {
          pendingPhoneRefreshes.delete(key)
        }
        if (entry.suppressed) {
          return
        }
        const afterSentAt = serverRows.sentAt?.(host.environmentId, fence, mode) ?? null
        if (afterSentAt !== null && afterSentAt !== beforeSentAt) {
          announcer.announceIfWatched?.(host.environmentId, fence)
          return
        }
        if (!beforeTooLarge && serverRows.tooLarge && hosts) {
          const postListing = await Promise.resolve()
            .then(() => hosts.list())
            .catch(() => null)
          if (postListing && serverRows.tooLarge(host.environmentId, postListing)) {
            announcer.announceIfWatched?.(host.environmentId, fence)
          }
        }
      })
      .catch(() => undefined)
  }
  if (deferred) {
    watchBackground()
    // A watch opened now still announces its ready; the notice goes out after the floor's read.
    announcer?.refreshed(host.environmentId)
    return
  }
  const refreshedListing = await withinFetchBound(refreshing, SERVER_FETCH_TIMEOUT_MS)
  if (!settled) {
    watchBackground()
  }
  announcer?.refreshed(host.environmentId)
  return refreshedListing
}

/**
 * Row notices for phones, held while a server's reads wait out a floor: a phone told then would only
 * re-read held rows. The notice goes out once the rows read after the floor are stored.
 */
export function announceRowChanges(
  { hosts, serverRows }: RowReadOptions,
  changed: (hostId: `runtime:${string}`) => void
): { announcer: RelayHostRowsAnnouncer; dispose: () => void } {
  const coordinator: RowReadCoordinator = {
    gateWaiting: new Map(),
    pendingPhoneRefreshes: new Map()
  }
  const sources: RelayHostRowsSources = {
    watchChanges: (host, expected, callbacks) => hosts.watchChanges(host, expected, callbacks),
    onStatusChanged: (listener) => hosts.onStatusChanged(listener),
    describe: () => describeRelayHosts(hosts),
    noticeGate: floorNoticeGate(serverRows, coordinator)
  }
  const announcer = new RelayHostRowsAnnouncer(sources, changed)
  coordinators.set(announcer, coordinator)
  // A removed, re-paired or unreachable server starts its reads over: no floor, and a refusal is probed again.
  const stops = [
    hosts.onEnvironmentRetired((environmentId) => serverRows.reads?.forget(environmentId)),
    hosts.onStatusChanged((contact) => {
      if (contact && !contact.inContact) {
        serverRows.reads?.forget(contact.environmentId)
      }
    })
  ]
  const dispose = (): void => {
    for (const stop of stops) {
      stop()
    }
    announcer.dispose()
  }
  return { announcer, dispose }
}

function floorNoticeGate(
  serverRows: ServerWorktreeRows,
  { gateWaiting, pendingPhoneRefreshes }: RowReadCoordinator
): RowNoticeGate {
  return (environmentId, exact, announce, again) => {
    const existing = gateWaiting.get(environmentId)
    if (existing) {
      existing.heardAgain = true
      return
    }
    if (!serverRows.reads?.deferred(environmentId)) {
      announce()
      return
    }
    const mode: ServerRowsMode = exact ? 'exact' : 'coarse'
    gateWaiting.set(environmentId, { heardAgain: false, mode })
    const prefix = `${environmentId}\0`
    const suffix = `\0${mode}`
    for (const [key, entry] of pendingPhoneRefreshes) {
      if (key.startsWith(prefix) && (!serverRows.separateModeSlots || key.endsWith(suffix))) {
        entry.suppressed = true
        pendingPhoneRefreshes.delete(key)
      }
    }
    const rawRefreshing = serverRows.refresh(environmentId, undefined, mode)
    void rawRefreshing.catch(() => undefined)
    void waitForCommit(serverRows, environmentId, rawRefreshing)
      .then(() => {
        const entry = gateWaiting.get(environmentId)
        gateWaiting.delete(environmentId)
        announce()
        if (entry?.heardAgain) {
          again()
        }
      })
      .catch(() => undefined)
  }
}
