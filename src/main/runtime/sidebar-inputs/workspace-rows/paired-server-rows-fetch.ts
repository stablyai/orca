import type {
  MobileDesktopRelayCallOptions,
  MobileDesktopRelayHosts
} from '../../mobile-desktop-relay/mobile-desktop-relay-hosts'
import type { ServerReadsInParts } from '../../mobile-desktop-relay/server-reads-in-parts'
import { fetchServerWorktreeRows } from '../../mobile-desktop-relay/server-worktree-fetch'
import { fetchPairedServerCatalog } from '../../../../shared/sidebar-list/catalog/paired-server-catalog'
import { publishRefresh, type ServerEntry } from './paired-server-rows-state'
import type { ServerRowsListener } from '../../mobile-desktop-relay/mobile-relay-host-rows-reads'

type FetchOptions = {
  hosts: MobileDesktopRelayHosts
  reads: ServerReadsInParts
  entry: ServerEntry
  isCurrent: (entry: ServerEntry) => boolean
  bumpRevision: () => void
  unconfirm: (entry: ServerEntry) => void
}

export const rowsFromCurrentContact = (entry: ServerEntry | undefined) =>
  entry?.inContact === true && entry.rowsContactGeneration === entry.contactGeneration

export async function refreshPairedServerEntry(
  options: FetchOptions & { rowListeners: ReadonlySet<ServerRowsListener> }
) {
  const { entry, isCurrent, rowListeners } = options
  do {
    entry.refreshAgain = false
    const previous = entry.rows
    const stored = await fetchPairedServerEntry(options)
    if (stored && previous && entry.rows && entry.confirmed) {
      for (const listener of rowListeners) {
        listener(entry.environmentId, entry.fence, previous, entry.rows)
      }
    }
    // A failed fetch with another queued leaves its joiners waiting on that one.
    if (stored || !entry.refreshAgain) {
      publishRefresh(entry, stored)
    }
  } while (entry.refreshAgain && isCurrent(entry))
}

export async function fetchPairedServerEntry(params: FetchOptions): Promise<boolean> {
  const { hosts, reads, entry, isCurrent, bumpRevision, unconfirm } = params
  const { contactGeneration } = entry
  const call = async (method: string, args?: unknown, options?: MobileDesktopRelayCallOptions) =>
    hosts.call({ environmentId: entry.environmentId }, method, args, {
      // Readers consume cached rows, so use the normal transport deadline to accept slow answers while bounding hung calls.
      expected: entry.identity,
      ...options,
      // Read on contact, ready or a change, never by a person: never a wake of an idle-stopped host.
      background: true
    })
  // Only on contact, ready, a replay or reposChanged, which every catalog write announces.
  const readCatalog = entry.catalogStale
  entry.catalogStale = false
  const [fetched, catalog] = await Promise.all([
    // An unreachable server keeps its last rows.
    fetchServerWorktreeRows(entry.environmentId, reads.forServer(entry.environmentId, call)),
    readCatalog
      ? fetchPairedServerCatalog(entry.environmentId, call, entry.catalog).catch(() => null)
      : null
  ])
  // Discard replies from pairings replaced or removed while fetching.
  if (!isCurrent(entry)) {
    return false
  }
  if (catalog) {
    entry.catalog = catalog
    bumpRevision()
  } else if (readCatalog) {
    entry.catalogStale = true
  }
  if (!fetched) {
    unconfirm(entry)
    return false
  }
  entry.rows = fetched.rows
  entry.rowsSentAt = fetched.sentAt
  entry.rowsReceivedAt = fetched.receivedAt
  // An answer from before a contact gap may keep its rows, but cannot vouch for them now.
  entry.rowsContactGeneration = contactGeneration
  entry.confirmed = rowsFromCurrentContact(entry)
  // Every answer moves the revision: rows carry activity that changes without a catalog event.
  bumpRevision()
  return true
}
