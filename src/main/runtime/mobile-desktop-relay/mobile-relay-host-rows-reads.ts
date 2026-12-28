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
  type RelayRowsWatch,
  type RelayHostRowsSources
} from './mobile-relay-host-rows-announcer'
import { withinFetchBound } from './mobile-relay-server-project-catalogs'
import type { ServerReadsInParts } from './server-reads-in-parts'
import {
  SERVER_FETCH_TIMEOUT_MS,
  serverRowKey,
  truncatedServerRows,
  type FetchedServerWorktreeRows
} from './server-worktree-fetch'

/** Exact rows as the server lists them, or its coarse snapshot rows read as row deltas. */
export type ServerRowsMode = 'exact' | 'coarse'

/** Whether a refresh stored rows or newly marked a refusal, and the host listing it verified after. */
export type RowsRefresh = {
  published: boolean
  listing?: MobileDesktopRelayListing
  snapshot?: Rows | null
  withdrawThrough?: () => number
}

/** Sidebar live rows or per-phone-request fetches, always read as the desktop. Mode defaults to exact. */
export type ServerWorktreeRows = {
  sync: (listing?: MobileDesktopRelayListing) => void | Promise<void>
  /** A failed refresh keeps browsing rows but cannot justify a shared filter change. */
  searchRowsCurrent?: (environmentId: string, fence: string, sentAt: number) => boolean
  invalidateSearchRows?: (environmentId: string) => void
  /** Fetch now or join the in-flight fetch. */
  refresh: (
    environmentId: string,
    host?: DescribedRelayHost,
    mode?: ServerRowsMode,
    retryTooLarge?: boolean
  ) => Promise<RowsRefresh | undefined>
  /** The server's rows did not fit one reply in this listing's epoch of it. */
  tooLarge?: (environmentId: string, listing: MobileDesktopRelayListing) => boolean
  /** The last successful reply under this pairing, with its own runtime identity and fetch times. */
  cached: (
    environmentId: string,
    fence: string,
    mode?: ServerRowsMode
  ) => FetchedServerWorktreeRows | null
  /** True when exact and coarse rows are separate slots, each with its own fetch. */
  readonly separateModeSlots?: boolean
  rowsInContact?: (environmentId: string, rows: Rows | null) => boolean
  onRowsPublished?: (listener: ServerRowsListener) => () => void
  /** Floors and refusals of row reads in parts; absent where rows are never read in parts. */
  readonly reads?: ServerReadsInParts
}

type RowReadOptions = { hosts: MobileDesktopRelayHosts; serverRows: ServerWorktreeRows }

function slotOf(serverRows: ServerWorktreeRows, mode: ServerRowsMode): string {
  return serverRows.separateModeSlots ? mode : ''
}

type Rows = FetchedServerWorktreeRows['rows']
export type ServerRowsListener = (id: string, fence: string, prev: Rows, next: Rows | null) => void
const unconfirmed = new WeakSet<Rows>()
const awaitingIcons = new WeakSet<Rows>()
const hiddenIcons = new WeakMap<Rows, Rows>()

/** Leave the server's own delta base intact, including on a failed read in parts. */
export function projectRelayedChatIcons(rows: Rows, latest?: Rows) {
  const held = hiddenIcons.get(rows)
  if (held && (!latest || held === rows)) {
    return held
  }
  if (!held && !rows.some((row) => row.emptyChatAgentTypes)) {
    hiddenIcons.set(rows, rows)
    return rows
  }
  const partial = latest && truncatedServerRows.has(latest)
  const icons = new Map<string, unknown>()
  for (const row of latest ?? []) {
    const key = partial || row.emptyChatAgentTypes ? serverRowKey(row) : null
    if (key) {
      icons.set(key, row.emptyChatAgentTypes)
    }
  }
  const display = rows.map((row) => {
    const key = latest && row.emptyChatAgentTypes ? serverRowKey(row) : null
    if (!row.emptyChatAgentTypes || (partial && key && !icons.has(key))) {
      return row
    }
    const { emptyChatAgentTypes: _old, ...rest } = row
    const types = key && icons.get(key)
    return types ? { ...rest, emptyChatAgentTypes: types } : rest
  })
  if (!latest) {
    hiddenIcons.set(rows, display)
  }
  return display
}

export function withdrawRelayedChatIcons(rows: Rows, pending = rows) {
  const display = projectRelayedChatIcons(rows)
  if (display !== rows) {
    unconfirmed.add(pending)
  }
  return display
}

export function relayedChatRows(rows: Rows | null, available: boolean) {
  return rows && (!available || unconfirmed.has(rows)) ? withdrawRelayedChatIcons(rows) : rows
}

export function hasWithdrawnChatIcons(...sets: (Rows | null)[]) {
  return sets.some((rows) => !!rows && unconfirmed.has(rows))
}

export function hasRelayedChatIcons(rows: Rows) {
  return rows.some(({ emptyChatAgentTypes: icons }) => Array.isArray(icons) && icons.length > 0)
}

function restoredIcons(rows: Rows, live: boolean, latest: Rows | null) {
  const hidden = hasWithdrawnChatIcons(latest)
  if (live) {
    unconfirmed.delete(rows)
  } else if (hidden) {
    unconfirmed.add(rows)
  }
  if ((latest && awaitingIcons.delete(latest)) || hidden) {
    if (live && hasRelayedChatIcons(rows)) {
      awaitingIcons.delete(rows)
      return true
    }
    awaitingIcons.add(rows)
  }
  return false
}

async function publishedBy(
  serverRows: ServerWorktreeRows,
  host: DescribedRelayHost,
  mode: ServerRowsMode,
  refreshing: Promise<RowsRefresh | undefined>,
  withdrawOnFailure = true
): Promise<'rows' | 'icons' | false> {
  const id = host.environmentId
  const fence = relayHostFence(host.identity)
  const slots: ServerRowsMode[] = serverRows.separateModeSlots
    ? [mode, mode === 'coarse' ? 'exact' : 'coarse']
    : [mode]
  const held = slots.map((slot) => serverRows.cached(id, fence, slot)?.rows ?? null)
  const hidden = held.filter((rows) => rows && unconfirmed.has(rows))
  const queuedAt = performance.now()
  const done = await refreshing.catch(() => undefined)
  if (!done?.published) {
    if (!withdrawOnFailure) {
      return false
    }
    // A queued read can fail after the other slot publishes an older reply.
    const cutoff = done?.withdrawThrough?.() ?? queuedAt
    let changed = false
    for (const slot of slots) {
      const cached = serverRows.cached(id, fence, slot)
      if (!cached || cached.sentAt > cutoff) {
        continue
      }
      const { rows } = cached
      if (unconfirmed.has(rows) && (hidden.includes(rows) || serverRows.onRowsPublished)) {
        continue
      }
      if (withdrawRelayedChatIcons(rows) !== rows) {
        changed = true
      }
    }
    return changed ? 'icons' : false
  }
  const { snapshot = held[0] } = done
  const current = serverRows.cached(id, fence, mode)?.rows ?? null
  const confirmed = !!current && serverRows.rowsInContact?.(id, current) !== false
  return current && restoredIcons(current, confirmed, snapshot) && !serverRows.onRowsPublished
    ? 'icons'
    : 'rows'
}

/**
 * Refreshes a server's rows for a phone's read. While a read waits out its floor, or outlasts the
 * fetch bound, the rows held answer at once and the phone is told once the read publishes.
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
          announcer.iconNotice(host)
        }
        return false
      }
      return Boolean(change)
    }
  }
  if (deferred) {
    announcer?.announceAfterRead(host, notice)
    // A watch opened now still announces its ready; the notice goes out after the floor's read.
    return
  }
  let settled = false
  const observed = published.then((change) => {
    if (!settled && change === 'icons') {
      announcer?.announceAfterRead(host, notice)
    }
    settled = true
    return refreshing
  })
  if (context) {
    return (await observed.catch(() => undefined))?.listing
  }
  const refreshed = await withinFetchBound(observed, SERVER_FETCH_TIMEOUT_MS)
  if (!settled) {
    settled = true
    announcer?.announceAfterRead(host, notice)
  }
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
  const forget = (environmentId: string) => {
    serverRows.invalidateSearchRows?.(environmentId)
    serverRows.reads?.forget(environmentId)
  }
  const stops = [
    hosts.onEnvironmentRetired(forget),
    hosts.onStatusChanged((contact) => {
      if (contact && !contact.inContact) {
        forget(contact.environmentId)
      }
    })
  ]
  // The same held watch can replace its host object on every failed reconnect.
  const withdrawnFor = new WeakMap<RelayRowsWatch, string>()
  const stopRows = serverRows.onRowsPublished?.((id, fence, previous, current) => {
    const watch = announcer.watchFor(id, 'held')
    if (!watch || relayHostFence(watch.host.identity) !== fence) {
      return
    }
    if (!current) {
      if (withdrawnFor.get(watch) !== fence && withdrawRelayedChatIcons(previous) !== previous) {
        withdrawnFor.set(watch, fence)
        announcer.iconNotice(watch.host)
        announcer.iconNotice(watch.host, 'flush')
      }
    } else {
      const confirmed = serverRows.rowsInContact?.(id, current) !== false
      if (confirmed) {
        withdrawnFor.delete(watch)
      }
      if (restoredIcons(current, confirmed, previous)) {
        const live = announcer.watchFor(id, 'live')
        if (live && announcer.quietSince(watch.host) === null) {
          return serverRows.reads?.deferred(id)
            ? announcer.refreshStarted(id)
            : announcer.iconNotice(watch.host)
        }
        // Join the shared read's notice without queuing another read behind its multipart floor.
        announcer.iconNotice(watch.host, 'cancel')
        announcer.announceAfterRead(watch.host, { slot: '', read: 'published' }, !live)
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
    const refresh = () => serverRows.refresh(environmentId, undefined, mode)
    return {
      slot: slotOf(serverRows, mode),
      read: () => publishedBy(serverRows, host, mode, refresh()).then(Boolean)
    }
  }
}
