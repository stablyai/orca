import type { ServerEntry } from './paired-server-rows-state'
import type { MobileDesktopRelayHosts } from '../../mobile-desktop-relay/mobile-desktop-relay-hosts'
import type { ServerReadsInParts } from '../../mobile-desktop-relay/server-reads-in-parts'
import { fetchPairedServerEntry } from './paired-server-rows-fetch'

export type FetchRoundContext = {
  hosts: MobileDesktopRelayHosts
  reads: ServerReadsInParts
  entry: ServerEntry
  /** The entry is still the producer's current one for its environment. */
  isCurrent: () => boolean
  bump: () => void
  unconfirm: () => void
}

/** Fetch until a watch event stops arriving mid-round; true only when the last round confirmed. */
export async function fetchRowsUntilCurrent(context: FetchRoundContext): Promise<boolean> {
  let confirmed = false
  do {
    context.entry.refreshAgain = false
    confirmed = await fetchRowsRound(context)
  } while (context.entry.refreshAgain && context.isCurrent())
  return confirmed
}

/** One fetch round; true only when its answer confirmed the rows under the current pairing. */
async function fetchRowsRound(context: FetchRoundContext): Promise<boolean> {
  const { hosts, reads, entry, isCurrent, bump, unconfirm } = context
  const { contactGeneration } = entry
  const { fetched, catalog, readCatalog } = await fetchPairedServerEntry(hosts, reads, entry)
  // Discard replies from pairings replaced or removed while fetching.
  if (!isCurrent()) {
    return false
  }
  if (catalog) {
    entry.catalog = catalog
    bump()
  } else if (readCatalog) {
    entry.catalogStale = true
  }
  if (!fetched) {
    unconfirm()
    return false
  }
  entry.rows = fetched.rows
  entry.rowsSentAt = fetched.sentAt
  // An answer from before a contact gap may keep its rows, but cannot vouch for them now.
  entry.confirmed = entry.inContact && entry.contactGeneration === contactGeneration
  // Every answer moves the revision: rows carry activity that changes without a catalog event.
  bump()
  return entry.confirmed
}
