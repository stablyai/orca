import type { MobileRelayServerWorktreeRow } from '../../../shared/remote-runtime/relay/mobile-relay-hosts-contract'
import type {
  MobileDesktopRelayHosts,
  MobileDesktopRelayListing
} from './mobile-desktop-relay-hosts'
import {
  relayHostFence,
  describeRelayHosts,
  type DescribedRelayHost
} from './mobile-relay-host-descriptions'
import type { RowNoticeGate } from './mobile-relay-host-held-notices'
import {
  RelayHostRowsAnnouncer,
  type RelayHostRowsSources
} from './mobile-relay-host-rows-announcer'
import { newerServerRows } from './on-demand-server-worktree-rows'
import { withinFetchBound } from './mobile-relay-server-project-catalogs'
import type { ServerReadsInParts } from './server-reads-in-parts'
import { SERVER_FETCH_TIMEOUT_MS } from './server-worktree-fetch'

/** Exact rows as the server lists them, or its coarse snapshot rows read as row deltas. */
export type ServerRowsMode = 'exact' | 'coarse'

/** Whether a refresh stored rows or newly marked a refusal, and the host listing it verified after. */
export type RowsRefresh = { published: boolean; listing?: MobileDesktopRelayListing }

/** Sidebar live rows or per-phone-request fetches, always read as the desktop. Mode defaults to exact. */
export type ServerWorktreeRows = {
  sync: (listing?: MobileDesktopRelayListing) => void | Promise<void>
  /** Fetch now or join the in-flight fetch. */
  refresh: (
    environmentId: string,
    host?: DescribedRelayHost,
    mode?: ServerRowsMode,
    retryTooLarge?: boolean
  ) => Promise<RowsRefresh | undefined>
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
  /** True when exact and coarse rows are separate slots, each with its own fetch. */
  readonly separateModeSlots?: boolean
  /** Floors and refusals of row reads in parts; absent where rows are never read in parts. */
  readonly reads?: ServerReadsInParts
}

type RowReadOptions = { hosts: MobileDesktopRelayHosts; serverRows: ServerWorktreeRows }

function slotOf(serverRows: ServerWorktreeRows, mode: ServerRowsMode): string {
  return serverRows.separateModeSlots ? mode : ''
}

type ServerRows = readonly MobileRelayServerWorktreeRow[]
const unconfirmed = new WeakMap<ServerRows, ServerRows>()

/** Leave the server's own delta base intact, including on a failed read in parts. */
export function relayedChatRows(rows: ServerRows | null, available: boolean) {
  if (!rows) {
    return null
  }
  if (!available && !unconfirmed.has(rows)) {
    const display = rows.some((row) => row.emptyChatAgentTypes)
      ? rows.map((row) => {
          if (!row.emptyChatAgentTypes) {
            return row
          }
          const { emptyChatAgentTypes: _icons, ...rest } = row
          return rest
        })
      : rows
    unconfirmed.set(rows, display)
  }
  return unconfirmed.get(rows) ?? rows
}

function hidIcons(rows: ServerRows | null) {
  const display = rows && unconfirmed.get(rows)
  return display && display !== rows
}

function publishedBy(
  serverRows: ServerWorktreeRows,
  host: DescribedRelayHost,
  mode: ServerRowsMode,
  refreshing: Promise<RowsRefresh | undefined>
): Promise<'rows' | 'icons' | false> {
  const id = host.environmentId
  const fence = relayHostFence(host.identity)
  // A snapshot poll may answer with the newer rows from either slot.
  function atStart(slot: ServerRowsMode, rows = serverRows.rows(id, fence, slot)) {
    if (!rows || unconfirmed.has(rows)) {
      return () => false
    }
    const sentAt = serverRows.sentAt(id, fence, slot)
    return () =>
      serverRows.rows(id, fence, slot) === rows &&
      serverRows.sentAt(id, fence, slot) === sentAt &&
      relayedChatRows(rows, false) !== rows
  }
  const previous = serverRows.rows(id, fence, mode)
  const snapshot = serverRows.separateModeSlots ? newerServerRows(serverRows, id, fence) : null
  const invalidate = atStart(mode, previous)
  const other = serverRows.separateModeSlots
    ? atStart(mode === 'coarse' ? 'exact' : 'coarse')
    : null
  // A phone may have returned held rows before this read settles.
  return refreshing
    .catch(() => undefined)
    .then((done) => {
      if (!done?.published) {
        const changed = invalidate()
        return other?.() || changed ? 'icons' : false
      }
      const current = serverRows.rows(id, fence, mode)
      if (current) {
        // The other slot can lose its icons while this read waits.
        const restoring = hidIcons(previous) || hidIcons(snapshot)
        unconfirmed.delete(current)
        if (
          restoring &&
          current.some(
            (row) => Array.isArray(row.emptyChatAgentTypes) && row.emptyChatAgentTypes.length > 0
          )
        ) {
          return 'icons'
        }
      }
      return 'rows'
    })
}

/**
 * Refreshes a server's rows for a phone's read. While a read waits out its floor, or outlasts the
 * fetch bound, the rows held answer at once and the phone is told once the read publishes.
 */
export async function refreshRelayedRows(
  { serverRows }: Pick<RowReadOptions, 'serverRows'>,
  announcer: RelayHostRowsAnnouncer | null,
  host: DescribedRelayHost,
  mode: ServerRowsMode,
  retryTooLarge?: boolean
): Promise<MobileDesktopRelayListing | void> {
  const deferred = serverRows.reads?.deferred(host.environmentId) === true
  const refreshing = serverRows.refresh(host.environmentId, host, mode, retryTooLarge)
  const published = publishedBy(serverRows, host, mode, refreshing)
  const notice = { slot: slotOf(serverRows, mode), read: async () => Boolean(await published) }
  if (deferred) {
    announcer?.announceAfterRead(host, notice)
    // A watch opened now still announces its ready; the notice goes out after the floor's read.
    announcer?.refreshed(host.environmentId)
    return
  }
  let settled = false
  const refreshed = await withinFetchBound(
    refreshing.finally(() => {
      settled = true
    }),
    SERVER_FETCH_TIMEOUT_MS
  )
  // Other phones need both withdrawal and recovery, even when this read finished quickly.
  if (!settled || (await published) === 'icons') {
    announcer?.announceAfterRead(host, notice)
  }
  announcer?.refreshed(host.environmentId)
  return refreshed?.listing
}

/**
 * Row notices for phones, held while a server's reads wait out a floor: a phone told then would only
 * re-read held rows. The notice goes out once the read after the floor ends.
 */
export function announceRowChanges(
  { hosts, serverRows }: RowReadOptions,
  changed: (hostId: `runtime:${string}`) => void
): { announcer: RelayHostRowsAnnouncer; dispose: () => void } {
  const sources: RelayHostRowsSources = {
    watchChanges: (host, expected, callbacks) => hosts.watchChanges(host, expected, callbacks),
    onStatusChanged: (listener) => hosts.onStatusChanged(listener),
    describe: () => describeRelayHosts(hosts),
    noticeGate: floorNoticeGate(serverRows)
  }
  const announcer = new RelayHostRowsAnnouncer(sources, changed)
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

function floorNoticeGate(serverRows: ServerWorktreeRows): RowNoticeGate {
  return (host, exact) => {
    const { environmentId } = host
    if (!serverRows.reads?.deferred(environmentId)) {
      return null
    }
    const mode: ServerRowsMode = exact ? 'exact' : 'coarse'
    return {
      slot: slotOf(serverRows, mode),
      read: async () =>
        Boolean(
          await publishedBy(
            serverRows,
            host,
            mode,
            serverRows.refresh(environmentId, undefined, mode)
          )
        )
    }
  }
}
