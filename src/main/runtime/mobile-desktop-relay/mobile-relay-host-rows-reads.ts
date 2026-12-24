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
  /** Cached rows may predate the current contact. */
  rowsInContact?: (environmentId: string, rows: ServerRows | null) => boolean
  /** A shared producer can restore withdrawn rows without a phone reading them. */
  onRowsPublished?: (listener: ServerRowsListener) => () => void
  /** Floors and refusals of row reads in parts; absent where rows are never read in parts. */
  readonly reads?: ServerReadsInParts
}

type RowReadOptions = { hosts: MobileDesktopRelayHosts; serverRows: ServerWorktreeRows }

function slotOf(serverRows: ServerWorktreeRows, mode: ServerRowsMode): string {
  return serverRows.separateModeSlots ? mode : ''
}

type ServerRows = readonly MobileRelayServerWorktreeRow[]
export type ServerRowsListener = (
  environmentId: string,
  fence: string,
  previous: ServerRows,
  current: ServerRows | null
) => void
const unconfirmed = new WeakSet<ServerRows>()
const hiddenIcons = new WeakMap<ServerRows, ServerRows>()

/** Leave the server's own delta base intact, including on a failed read in parts. */
export function projectRelayedChatIcons(rows: ServerRows, latest?: ServerRows) {
  const held = hiddenIcons.get(rows)
  if (held && (!latest || held === rows)) {
    return held
  }
  if (!held && !rows.some((row) => row.emptyChatAgentTypes)) {
    hiddenIcons.set(rows, rows)
    return rows
  }
  const icons = new Map<string, unknown>()
  for (const row of latest ?? []) {
    if (row.emptyChatAgentTypes && typeof row.worktreeId === 'string') {
      icons.set(row.worktreeId, row.emptyChatAgentTypes)
    }
  }
  const display = rows.map((row) => {
    if (!row.emptyChatAgentTypes) {
      return row
    }
    const { emptyChatAgentTypes: _old, ...rest } = row
    const types = typeof row.worktreeId === 'string' && icons.get(row.worktreeId)
    return types ? { ...rest, emptyChatAgentTypes: types } : rest
  })
  if (!latest) {
    hiddenIcons.set(rows, display)
  }
  return display
}

export function withdrawRelayedChatIcons(rows: ServerRows, pending = rows) {
  const display = projectRelayedChatIcons(rows)
  if (display !== rows) {
    unconfirmed.add(pending)
  }
  return display
}

export function relayedChatRows(rows: ServerRows | null, available: boolean) {
  return rows && (!available || unconfirmed.has(rows)) ? withdrawRelayedChatIcons(rows) : rows
}

export function hasWithdrawnChatIcons(...sets: (ServerRows | null)[]) {
  return sets.some((rows) => !!rows && unconfirmed.has(rows))
}

export function hasRelayedChatIcons(rows: ServerRows) {
  return rows.some(({ emptyChatAgentTypes: icons }) => Array.isArray(icons) && icons.length > 0)
}

function restoredChatIcons(current: ServerRows, ...prior: (ServerRows | null)[]) {
  const restoring = hasWithdrawnChatIcons(...prior)
  unconfirmed.delete(current)
  return restoring && hasRelayedChatIcons(current)
}

function publishedBy(
  serverRows: ServerWorktreeRows,
  host: DescribedRelayHost,
  mode: ServerRowsMode,
  refreshing: Promise<RowsRefresh | undefined>,
  withdrawOnFailure = true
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
      // On-demand joiners may own the pending notice. The shared producer announces its own.
      (!serverRows.onRowsPublished || !unconfirmed.has(rows)) &&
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
        if (!withdrawOnFailure) {
          return false
        }
        const changed = invalidate()
        return other?.() || changed ? 'icons' : false
      }
      const current = serverRows.rows(id, fence, mode)
      // A shared producer reports its own restorations, including when a phone joined the read.
      if (current && serverRows.rowsInContact?.(id, current) === false) {
        if (!serverRows.onRowsPublished && hasWithdrawnChatIcons(previous, snapshot)) {
          unconfirmed.add(current)
        }
      } else if (current && restoredChatIcons(current, previous, snapshot)) {
        return serverRows.onRowsPublished ? false : 'icons'
      }
      return 'rows'
    })
}

/**
 * Phone reads waiting out the floor or fetch bound return held rows, then notify on publication.
 * An on-demand context miss does not withdraw icons. The shared producer reports its own failures.
 */
export async function refreshRelayedRows(
  { serverRows }: Pick<RowReadOptions, 'serverRows'>,
  announcer: RelayHostRowsAnnouncer | null,
  host: DescribedRelayHost,
  source: ServerRowsMode | 'context',
  retryTooLarge?: boolean
): Promise<MobileDesktopRelayListing | void> {
  const context = source === 'context'
  const mode = context ? 'exact' : source
  const deferred = !context && serverRows.reads?.deferred(host.environmentId) === true
  const refreshing = serverRows.refresh(host.environmentId, host, mode, retryTooLarge)
  const published = publishedBy(serverRows, host, mode, refreshing, !context)
  const notice = {
    slot: slotOf(serverRows, mode),
    read: async () => {
      const change = await published
      if (change === 'icons' && announcer?.quietSince(host) === null) {
        // A phone can restore icons before a reopened stream is ready to vouch for its rows.
        const watch = announcer.watchFor(host.environmentId, 'held')
        if (watch && relayHostFence(watch.host.identity) === relayHostFence(host.identity)) {
          announcer.iconsChanged(host)
        }
        return false
      }
      return Boolean(change)
    }
  }
  if (deferred) {
    announcer?.announceAfterRead(host, notice)
    // A watch opened now still announces its ready; the notice goes out after the floor's read.
    announcer?.refreshed(host.environmentId)
    return
  }
  // The desktop can restore the shared cache even if no phone joins its read.
  let pending = true
  const observed = published.then((change) => {
    if (pending && change === 'icons') {
      announcer?.announceAfterRead(host, notice)
    }
    pending = false
    return refreshing
  })
  if (context) {
    return (await observed.catch(() => undefined))?.listing
  }
  const refreshed = await withinFetchBound(observed, SERVER_FETCH_TIMEOUT_MS)
  if (pending) {
    pending = false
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
  // One phone can hide icons before a failed refresh tells the others.
  const reportedWithdrawals = new WeakSet<DescribedRelayHost>()
  const stopRows = serverRows.onRowsPublished?.((id, fence, previous, current) => {
    const host = announcer.watchFor(id, 'held')?.host
    if (!host || relayHostFence(host.identity) !== fence) {
      return
    }
    if (!current) {
      if (!reportedWithdrawals.has(host) && withdrawRelayedChatIcons(previous) !== previous) {
        reportedWithdrawals.add(host)
        announcer.iconsChanged(host, 'withdraw')
      }
    } else if (serverRows.rowsInContact?.(id, current) === false) {
      // A phone may never read this intermediate reply. Carry its pending notice across the gap.
      if (unconfirmed.has(previous)) {
        unconfirmed.add(current)
      }
    } else {
      reportedWithdrawals.delete(host)
      if (restoredChatIcons(current, previous)) {
        announcer.iconsChanged(host)
      }
    }
  })
  const dispose = (): void => {
    stopRows?.()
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
