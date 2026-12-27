import type { ServerEntry } from './paired-server-rows-state'
import type {
  MobileDesktopRelayHosts,
  MobileDesktopRelayListing
} from '../../mobile-desktop-relay/mobile-desktop-relay-hosts'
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

/** Fetch until a watch event stops arriving mid-round; publish stored rows before any retry round. */
export async function refreshRowsUntilSettled(
  context: FetchRoundContext,
  publish: (confirmed: boolean, listing?: MobileDesktopRelayListing) => void
): Promise<void> {
  do {
    context.entry.refreshAgain = false
    const stored = await fetchRowsRound(context)
    if (stored || !context.entry.refreshAgain) {
      // A paired Git call may only answer from rows this fetch confirmed under the current pairing.
      let listing: MobileDesktopRelayListing | undefined
      if (stored && context.entry.confirmed && context.isCurrent()) {
        try {
          const hostListing = await context.hosts.list()
          if (context.entry.confirmed && context.isCurrent()) {
            listing = hostListing
          }
        } catch {
          // Callers drop this promise; withdrawing the confirmation is the whole answer.
          context.unconfirm()
        }
      }
      publish(stored, listing)
    }
  } while (context.entry.refreshAgain && context.isCurrent())
}

/** One fetch round; true when its answer stored rows under the current pairing. */
async function fetchRowsRound(context: FetchRoundContext): Promise<boolean> {
  const { hosts, reads, entry, isCurrent, bump, unconfirm } = context
  return fetchPairedServerEntry({
    hosts,
    reads,
    entry,
    isCurrent,
    bumpRevision: bump,
    unconfirm
  })
}
