import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import {
  RELAY_LIST_NAMED_MAX,
  type ProviderRelayInfo
} from '../daemon/protocol/daemon-provider-relay-protocol'
import { BoundedMap } from '../../shared/collections/bounded-map'
import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import { providerRelayChannel, type ProviderRelayChannel } from './provider-relay-channel'

const LIST_TIMEOUT_MS = 3_000

/** One daemon start's listing, shared by every caller and fresh this long after it settles. */
const INSTANCE_LISTING_FRESH_MS = 2_000
type Listing = ReadonlyMap<string, ProviderRelayInfo>
type InstanceListing = {
  settledAt: number
  /** Only an answer is reused; an unanswered listing is asked again by the next caller. */
  answered: boolean
  listing: Promise<Listing | null>
  /** The answer's cleanup, run once by the first ask that acts on it; an observer never runs it. */
  kept: Promise<void> | null
  /** Its cleanup is still running: every ask joins this listing until it ends, fresh or not. */
  cleaning: boolean
  /** The answer once it arrived, for reads that need no ask. */
  answer: Listing | null
  keep: () => Promise<void>
}
/**
 * By daemon start, or by daemon start and one relay, in the order they were asked: expiry walks
 * from the oldest and stops at the first it keeps, so an ask never visits every entry.
 */
const instanceListings = new Map<string, InstanceListing>()
/** Each daemon start's listings still awaiting their answer. */
const pendingByInstance = new Map<string, number>()
/**
 * Relays named while their start had a listing pending, up to the daemon's limit per batch: they go
 * together once it settles, so a burst of N chats costs about N / 1,024 listings.
 */
type Batch = { ids: string[]; entry: InstanceListing; send: () => void }
const batches = new Map<string, Batch[]>()
/** Starts whose daemon predates the relay filter (it answered with relays nobody named). */
const unfiltered = new BoundedMap<string, true>({ maxEntries: 64 })

/** The launch inventory's cleanup of an answer: ends relays this build can't reattach. */
let cleanup: (
  channel: ProviderRelayChannel,
  relays: readonly ProviderRelayInfo[]
) => Promise<void> = async () => {}

export function installProviderRelayListingCleanup(installed: typeof cleanup): void {
  cleanup = installed
}

const keyOf = (instance: string, relayId: string | undefined): string =>
  relayId === undefined ? instance : `${instance}\n${relayId}`

/**
 * The relays one daemon start holds, by relay id; null when it didn't answer. `fresh` asks again
 * unless a listing is in flight (a send or a failed attach must not reuse an answer); otherwise an
 * answer settled within 2 s answers. An unanswered one is never reused. `observe` only reads: it
 * neither ends relays nor records anything. `relayId` asks about that relay alone (one row);
 * relays named while their start already has a listing pending are asked together after it.
 */
export async function listProviderRelayInstance(
  client: DaemonClient,
  instance: string,
  fresh = false,
  observe = false,
  relayId?: string
): Promise<Listing | null> {
  const entry = instanceListing(client, instance, fresh, relayId)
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

function reusable(cached: InstanceListing | undefined, fresh: boolean): cached is InstanceListing {
  return (
    cached !== undefined &&
    (cached.settledAt === Number.POSITIVE_INFINITY ||
      cached.cleaning ||
      (!fresh && cached.answered && Date.now() - cached.settledAt < INSTANCE_LISTING_FRESH_MS))
  )
}

function instanceListing(
  client: DaemonClient,
  instance: string,
  fresh: boolean,
  named: string | undefined
): InstanceListing {
  const relayId = unfiltered.has(instance) ? undefined : named
  const key = keyOf(instance, relayId)
  const cached = instanceListings.get(key)
  if (reusable(cached, fresh)) {
    return cached
  }
  expireInstanceListings()
  const queued = relayId === undefined ? undefined : batches.get(instance)
  const batch = queued?.at(-1)
  if (relayId !== undefined && batch && batch.ids.length < RELAY_LIST_NAMED_MAX) {
    batch.ids.push(relayId)
    remember(key, batch.entry)
    return batch.entry
  }
  const entry = newEntry()
  const channel = providerRelayChannel(client)
  if (relayId !== undefined && pendingByInstance.has(instance)) {
    const ids = [relayId]
    let send = (): void => {}
    entry.listing = new Promise((resolve) => {
      send = () => resolve(ask(entry, channel, instance, ids))
    })
    batches.set(instance, [...(queued ?? []), { ids, entry, send }])
  } else {
    entry.listing = ask(entry, channel, instance, relayId === undefined ? undefined : [relayId])
  }
  remember(key, entry)
  return entry
}

function newEntry(): InstanceListing {
  return {
    settledAt: Number.POSITIVE_INFINITY,
    answered: false,
    listing: Promise.resolve(null),
    kept: null,
    cleaning: false,
    answer: null,
    keep: async () => {}
  }
}

/** Last in the asking order, so expiry meets it after every older entry. */
function remember(key: string, entry: InstanceListing): void {
  instanceListings.delete(key)
  instanceListings.set(key, entry)
}

/** Only a settled answer within its 2 s is ever reused: older ones (a restarted daemon's) go. */
function expireInstanceListings(): void {
  for (const [key, old] of instanceListings) {
    if (old.cleaning || Date.now() - old.settledAt < INSTANCE_LISTING_FRESH_MS) {
      return
    }
    instanceListings.delete(key)
  }
}

function ask(
  entry: InstanceListing,
  channel: ProviderRelayChannel,
  instance: string,
  ids: readonly string[] | undefined
): Promise<Listing | null> {
  pendingByInstance.set(instance, (pendingByInstance.get(instance) ?? 0) + 1)
  return withTimeout(
    channel.list(LIST_TIMEOUT_MS, ids).catch(() => null),
    LIST_TIMEOUT_MS,
    null
  )
    .then((result) => {
      // A reply from another start (the client reconnected) says nothing about this one.
      if (!result || (result.daemonInstance !== undefined && result.daemonInstance !== instance)) {
        return null
      }
      if (ids && result.relays.length > ids.length) {
        unfiltered.set(instance, true)
      }
      entry.keep = () => cleanup(channel, result.relays)
      entry.answered = true
      entry.answer = new Map(result.relays.map((info) => [info.relayId, info]))
      return entry.answer
    })
    .finally(() => {
      entry.settledAt = Date.now()
      const pending = (pendingByInstance.get(instance) ?? 1) - 1
      if (pending > 0) {
        pendingByInstance.set(instance, pending)
        return
      }
      pendingByInstance.delete(instance)
      const queued = batches.get(instance) ?? []
      batches.delete(instance)
      for (const batch of queued) {
        batch.send()
      }
    })
}

/** Its daemon start's latest answer (asked by anyone) says the daemon idle-stopped this relay. */
export function providerRelayListedIdleStopped(instance: string, relayId: string): boolean {
  const answered = (key: string) => instanceListings.get(key)?.answer?.get(relayId)
  return (answered(instance) ?? answered(keyOf(instance, relayId)))?.exit?.idleStopped === true
}
