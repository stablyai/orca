import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import type { ProviderRelayInfo } from '../daemon/protocol/daemon-provider-relay-protocol'
import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import { providerRelayChannel, type ProviderRelayChannel } from './provider-relay-channel'
import {
  isTargetedRelayIdleStopped,
  lookupTargetedProviderRelay,
  lookupTargetedProviderRelayBatch,
  type TargetedRelayLookupResult
} from './provider-relay-targeted-lookup'

const LIST_TIMEOUT_MS = 3_000
/** One daemon start's listing, shared by every caller and fresh this long after it settles. */
const INSTANCE_LISTING_FRESH_MS = 2_000

type KeepRelays = (
  channel: ProviderRelayChannel,
  instance: string,
  relays: readonly ProviderRelayInfo[]
) => Promise<void>

type InstanceListing = {
  settledAt: number
  answered: boolean
  listing: Promise<ReadonlyMap<string, ProviderRelayInfo> | null>
  kept: Promise<void> | null
  cleaning: boolean
  answer: ReadonlyMap<string, ProviderRelayInfo> | null
  keep: () => Promise<void>
}

/** By daemon start; bounded by the daemons this app has talked to. */
const instanceListings = new Map<string, InstanceListing>()

export function activeInstanceCleanup(instance: string): Promise<void> | null {
  const cached = instanceListings.get(instance)
  return cached?.cleaning ? cached.kept : null
}

/** Its daemon start's latest answer (asked by anyone) says the daemon idle-stopped this relay. */
export function providerRelayListedIdleStopped(instance: string, relayId: string): boolean {
  return (
    instanceListings.get(instance)?.answer?.get(relayId)?.exit?.idleStopped === true ||
    isTargetedRelayIdleStopped(instance, relayId)
  )
}

async function promoteUnfilteredListing(
  channel: ProviderRelayChannel,
  instance: string,
  relays: readonly ProviderRelayInfo[],
  observe: boolean,
  keepRelays: KeepRelays
): Promise<void> {
  const answer = new Map(relays.map((info) => [info.relayId, info]))
  const entry: InstanceListing = {
    settledAt: Date.now(),
    answered: true,
    listing: Promise.resolve(answer),
    kept: null,
    cleaning: false,
    answer,
    keep: () => keepRelays(channel, instance, relays)
  }
  instanceListings.set(instance, entry)
  if (!observe) {
    entry.cleaning = true
    entry.kept = entry.keep().finally(() => {
      entry.cleaning = false
      entry.settledAt = Date.now()
    })
    await entry.kept
  }
}

export async function listProviderRelayInstanceWith(
  client: DaemonClient,
  instance: string,
  fresh: boolean,
  observe: boolean,
  keepRelays: KeepRelays
): Promise<ReadonlyMap<string, ProviderRelayInfo> | null> {
  const entry = instanceListing(client, instance, fresh, keepRelays)
  const listing = await entry.listing
  if (listing && !observe) {
    if (!entry.kept) {
      entry.cleaning = true
      entry.kept = entry.keep().finally(() => {
        entry.cleaning = false
        entry.settledAt = Date.now()
      })
    }
    await entry.kept
  }
  return listing
}

function instanceListing(
  client: DaemonClient,
  instance: string,
  fresh: boolean,
  keepRelays: KeepRelays
): InstanceListing {
  const cached = instanceListings.get(instance)
  if (
    cached &&
    (cached.settledAt === Number.POSITIVE_INFINITY ||
      cached.cleaning ||
      (!fresh && cached.answered && Date.now() - cached.settledAt < INSTANCE_LISTING_FRESH_MS))
  ) {
    return cached
  }
  const channel = providerRelayChannel(client)
  const entry: InstanceListing = {
    settledAt: Number.POSITIVE_INFINITY,
    answered: false,
    listing: Promise.resolve(null),
    kept: null,
    cleaning: false,
    answer: null,
    keep: async () => {}
  }
  entry.listing = withTimeout(
    channel.list(LIST_TIMEOUT_MS).catch(() => null),
    LIST_TIMEOUT_MS,
    null
  )
    .then(async (result) => {
      if (!result || (result.daemonInstance !== undefined && result.daemonInstance !== instance)) {
        return null
      }
      entry.keep = () => keepRelays(channel, instance, result.relays)
      entry.answered = true
      entry.answer = new Map(result.relays.map((info) => [info.relayId, info]))
      return entry.answer
    })
    .finally(() => {
      entry.settledAt = Date.now()
    })
  for (const [key, old] of instanceListings) {
    if (!old.cleaning && Date.now() - old.settledAt >= INSTANCE_LISTING_FRESH_MS) {
      instanceListings.delete(key)
    }
  }
  instanceListings.set(instance, entry)
  return entry
}

export async function prefetchProviderRelayInstanceBatchWith(
  client: DaemonClient,
  instance: string,
  relayIds: readonly string[],
  observe: boolean,
  keepRelays: KeepRelays
): Promise<void> {
  await lookupTargetedProviderRelayBatch(client, instance, relayIds, {
    observe,
    beforeCleanup: () => activeInstanceCleanup(instance),
    onUnfilteredListing: (ch, relays) =>
      promoteUnfilteredListing(ch, instance, relays, observe, keepRelays),
    keep: (ch, relays) => keepRelays(ch, instance, relays)
  })
}

export async function listProviderRelayOneWith(
  client: DaemonClient,
  instance: string,
  relayId: string,
  fresh: boolean,
  observe: boolean,
  keepRelays: KeepRelays
): Promise<TargetedRelayLookupResult> {
  const cached = instanceListings.get(instance)
  if (
    cached &&
    (cached.settledAt === Number.POSITIVE_INFINITY ||
      cached.cleaning ||
      (!fresh && cached.answered && Date.now() - cached.settledAt < INSTANCE_LISTING_FRESH_MS))
  ) {
    const listing = await listProviderRelayInstanceWith(
      client,
      instance,
      false,
      observe,
      keepRelays
    )
    return listing
      ? { answered: true, info: listing.get(relayId) ?? null }
      : { answered: false, info: null }
  }
  return lookupTargetedProviderRelay(client, instance, relayId, {
    fresh,
    observe,
    beforeCleanup: () => activeInstanceCleanup(instance),
    onUnfilteredListing: (ch, relays) =>
      promoteUnfilteredListing(ch, instance, relays, observe, keepRelays),
    keep: (channel, relays) => keepRelays(channel, instance, relays)
  })
}
