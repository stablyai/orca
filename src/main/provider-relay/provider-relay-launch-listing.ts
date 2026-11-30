import type { ProviderRelayInfo } from '../daemon/protocol/daemon-provider-relay-protocol'
import { BoundedMap } from '../../shared/collections/bounded-map'

/** Output the agent printed that no app took. */
export function keptProviderRelayUnread(info: ProviderRelayInfo): boolean {
  return info.nextSeq - 1 > info.ackedSeq
}

/** Past this, a startup reattach asks its daemon start fresh like any other ask. */
const LAUNCH_LISTING_MS = 5 * 60_000

/** By daemon start; bounded by the daemons this app has talked to. */
const launchListings = new Map<
  string,
  { listing: ReadonlyMap<string, ProviderRelayInfo>; at: number }
>()

/** Chats whose attach failed this run: their asks go to the daemon again from then on. */
const spent = new BoundedMap<string, true>({ maxEntries: 1_024 })

/** A failed attach: the chat's next ask can't trust what the launch pass listed. */
export function spendProviderRelayLaunchListing(chatKey: string): void {
  spent.set(chatKey, true)
}

/** This chat's attach failed this run, so its asks go to the daemon itself. */
export function providerRelayLaunchListingSpent(chatKey: string): boolean {
  return spent.has(chatKey)
}

/** Keeps the launch pass's listing of a daemon start, and hands it back. */
export function rememberLaunchListing(
  instance: string,
  listing: ReadonlyMap<string, ProviderRelayInfo> | null
): ReadonlyMap<string, ProviderRelayInfo> | null {
  if (listing) {
    const kept = { listing, at: Date.now() }
    launchListings.set(instance, kept)
    // Startup is the only reader; the snapshot goes when its window ends, read again or not.
    setTimeout(() => {
      if (launchListings.get(instance) === kept) {
        launchListings.delete(instance)
      }
    }, LAUNCH_LISTING_MS).unref?.()
  }
  return listing
}

/**
 * The daemon start's launch listing, which the startup reattach of every chat it keeps reads: a
 * burst of reattaches lists each start once, not once per chat. A failed attach still asks fresh.
 */
export function providerRelayLaunchListing(
  instance: string,
  chatKey: string
): ReadonlyMap<string, ProviderRelayInfo> | null {
  if (providerRelayLaunchListingSpent(chatKey)) {
    return null
  }
  const kept = launchListings.get(instance)
  if (kept && Date.now() - kept.at < LAUNCH_LISTING_MS) {
    return kept.listing
  }
  launchListings.delete(instance)
  return null
}
