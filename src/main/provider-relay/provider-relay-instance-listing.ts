import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import type {
  ProviderRelayInfo,
  ProviderRelayListResult
} from '../daemon/protocol/daemon-provider-relay-protocol'
import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import { providerRelayChannel, type ProviderRelayChannel } from './provider-relay-channel'
import { keepListedProviderRelays } from './provider-relay-listing-cleanup'

export const RELAY_LIST_TIMEOUT_MS = 3_000
/** One daemon start's listing, shared by every caller and fresh this long after it settles. */
const INSTANCE_LISTING_FRESH_MS = 2_000
/** Cap per-instance metadata maps across long-lived processes that see many daemon restarts. */
const MAX_TRACKED_INSTANCES = 64

export type InstanceListing = {
  settledAt: number
  /** Only an answer is reused; an unanswered listing is asked again by the next caller. */
  answered: boolean
  /** This daemon emits `outputEnded` on finished relays (`closesFinishedRelays: true`). */
  reportsOutputEnded: boolean
  listing: Promise<ReadonlyMap<string, ProviderRelayInfo> | null>
  /** The answer's cleanup, run once by the first ask that acts on it; an observer never runs it. */
  kept: Promise<void> | null
  /** Its cleanup is still running: every ask joins this listing until it ends, fresh or not. */
  cleaning: boolean
  /** Marked stale by a shared relay hand-back/exit so callers re-query the daemon fresh. */
  invalidated?: boolean
  /** The answer once it arrived, for reads that need no ask. */
  answer: Map<string, ProviderRelayInfo> | null
  keep: () => Promise<void>
}

export type RelayIdFilterSupport = 'supported' | 'unsupported'

/** By daemon start; bounded by the daemons this app has talked to. */
const instanceListings = new Map<string, InstanceListing>()
/** Relays whose latest full or targeted listing reported `exit.idleStopped === true`. */
const idleStoppedRelays = new Map<string, Set<string>>()
/** Whether a daemon start honors `relayIds` on `relayList` (absent = not yet observed). */
const relayIdFilterSupport = new Map<string, RelayIdFilterSupport>()
/** Latest `closesFinishedRelays` observed for each daemon start. */
const reportsOutputEndedByInstance = new Map<string, boolean>()
/** Monotonic invalidation counter preventing pre-handback in-flight listings from populating the cache. */
let listingEpoch = 0

export function currentProviderRelayListingEpoch(): number {
  return listingEpoch
}

export function invalidateProviderRelayInstanceListing(instance?: string, relayId?: string): void {
  listingEpoch++
  if (instance !== undefined) {
    const entry = instanceListings.get(instance)
    if (entry) {
      entry.invalidated = true
      instanceListings.delete(instance)
    }
    return
  }
  if (relayId !== undefined) {
    for (const [key, entry] of instanceListings) {
      if (!entry.answered || entry.answer?.has(relayId)) {
        entry.invalidated = true
        instanceListings.delete(key)
      }
    }
  }
}

function touchBounded<V>(map: Map<string, V>, key: string, value: V): void {
  map.delete(key)
  map.set(key, value)
  if (map.size > MAX_TRACKED_INSTANCES) {
    const oldest = map.keys().next().value
    if (oldest !== undefined && oldest !== key) {
      map.delete(oldest)
    }
  }
}

export function providerRelayFilterSupport(instance: string): RelayIdFilterSupport | undefined {
  return relayIdFilterSupport.get(instance)
}

export function noteProviderRelayFilterSupport(
  instance: string,
  support: RelayIdFilterSupport
): void {
  touchBounded(relayIdFilterSupport, instance, support)
}

export function currentProviderRelayInstanceListing(instance: string): InstanceListing | undefined {
  return instanceListings.get(instance)
}

function noteReportsOutputEnded(instance: string, reportsOutputEnded: boolean): void {
  touchBounded(reportsOutputEndedByInstance, instance, reportsOutputEnded)
}

function replaceIdleStoppedRelays(instance: string, relays: readonly ProviderRelayInfo[]): void {
  const stopped = new Set<string>()
  for (const info of relays) {
    if (info.exit?.idleStopped === true) {
      stopped.add(info.relayId)
    }
  }
  if (stopped.size > 0) {
    touchBounded(idleStoppedRelays, instance, stopped)
  } else {
    idleStoppedRelays.delete(instance)
  }
}

export function noteTargetedProviderRelayObservation(
  instance: string,
  relayId: string,
  info: ProviderRelayInfo | null,
  reportsOutputEnded: boolean,
  listingBefore: InstanceListing | undefined,
  epochBefore?: number
): void {
  noteReportsOutputEnded(instance, reportsOutputEnded)
  if (epochBefore !== undefined && epochBefore !== listingEpoch) {
    return
  }
  const current = instanceListings.get(instance)
  // Never overwrite a newer full listing that answered while this targeted request was in flight.
  if (current && current !== listingBefore && current.answered) {
    return
  }
  if (info?.exit?.idleStopped === true) {
    const set = idleStoppedRelays.get(instance) ?? new Set<string>()
    set.add(relayId)
    touchBounded(idleStoppedRelays, instance, set)
  } else {
    const set = idleStoppedRelays.get(instance)
    if (set) {
      set.delete(relayId)
      if (set.size === 0) {
        idleStoppedRelays.delete(instance)
      }
    }
  }
  if (
    current &&
    current === listingBefore &&
    current.answered &&
    !current.cleaning &&
    current.answer
  ) {
    if (info) {
      current.answer.set(relayId, info)
    } else {
      current.answer.delete(relayId)
    }
  }
}

function pruneExpiredInstanceListings(keepInstance: string): void {
  const now = Date.now()
  for (const [key, old] of instanceListings) {
    if (key !== keepInstance && !old.cleaning && now - old.settledAt >= INSTANCE_LISTING_FRESH_MS) {
      instanceListings.delete(key)
    }
  }
}

export function reusableProviderRelayInstanceListing(
  instance: string,
  fresh: boolean
): InstanceListing | null {
  const cached = instanceListings.get(instance)
  if (
    cached &&
    (cached.settledAt === Number.POSITIVE_INFINITY ||
      cached.cleaning ||
      (!fresh && cached.answered && Date.now() - cached.settledAt < INSTANCE_LISTING_FRESH_MS))
  ) {
    return cached
  }
  return null
}

export async function finishProviderRelayInstanceListing(
  entry: InstanceListing,
  observe: boolean
): Promise<ReadonlyMap<string, ProviderRelayInfo> | null> {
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

export function startProviderRelayInstanceListing(
  client: DaemonClient,
  instance: string,
  fresh: boolean
): InstanceListing {
  const reusable = reusableProviderRelayInstanceListing(instance, fresh)
  if (reusable) {
    return reusable
  }
  const channel = providerRelayChannel(client)
  const entry: InstanceListing = {
    settledAt: Number.POSITIVE_INFINITY,
    answered: false,
    reportsOutputEnded: reportsOutputEndedByInstance.get(instance) ?? false,
    listing: Promise.resolve(null),
    kept: null,
    cleaning: false,
    answer: null,
    keep: async () => {}
  }
  entry.listing = withTimeout(
    channel.list(RELAY_LIST_TIMEOUT_MS).catch(() => null),
    RELAY_LIST_TIMEOUT_MS,
    null
  )
    .then(async (result) => {
      // A reply from another start (the client reconnected) says nothing about this one.
      if (!result || (result.daemonInstance !== undefined && result.daemonInstance !== instance)) {
        return null
      }
      noteProviderRelayFilterSupport(
        instance,
        result.listsChats === true || result.closesFinishedRelays === true
          ? 'supported'
          : 'unsupported'
      )
      entry.keep = () => keepListedProviderRelays(channel, instance, result.relays)
      entry.answered = true
      entry.reportsOutputEnded = result.closesFinishedRelays === true
      noteReportsOutputEnded(instance, entry.reportsOutputEnded)
      replaceIdleStoppedRelays(instance, result.relays)
      entry.answer = new Map(result.relays.map((info) => [info.relayId, info]))
      return entry.answer
    })
    .finally(() => {
      entry.settledAt = Date.now()
    })
  // Only a settled answer within its 2 s is ever reused: older ones (a restarted daemon's) go.
  pruneExpiredInstanceListings(instance)
  instanceListings.set(instance, entry)
  return entry
}

export function adoptProviderRelayFullListing(
  channel: ProviderRelayChannel,
  instance: string,
  result: ProviderRelayListResult,
  listingBefore: InstanceListing | undefined,
  epochBefore?: number
): InstanceListing {
  const reportsOutputEnded = result.closesFinishedRelays === true
  const answer = new Map(result.relays.map((info) => [info.relayId, info]))
  const invalidated = epochBefore !== undefined && epochBefore !== listingEpoch
  const entry: InstanceListing = {
    settledAt: Date.now(),
    answered: true,
    reportsOutputEnded,
    listing: Promise.resolve(answer),
    kept: null,
    cleaning: false,
    ...(invalidated ? { invalidated: true } : {}),
    answer,
    keep: () => keepListedProviderRelays(channel, instance, result.relays)
  }
  noteReportsOutputEnded(instance, reportsOutputEnded)
  const current = instanceListings.get(instance)
  if (!(current && current !== listingBefore && current.answered)) {
    replaceIdleStoppedRelays(instance, result.relays)
  }
  if (!invalidated && current === listingBefore) {
    pruneExpiredInstanceListings(instance)
    instanceListings.set(instance, entry)
  }
  return entry
}

/**
 * The relays one daemon start holds, by relay id; null when it didn't answer. `fresh` asks again
 * unless a listing is in flight (a send or a failed attach must not reuse an answer); otherwise an
 * answer settled within 2 s answers. An unanswered one is never reused. `observe` only reads: it
 * neither ends relays nor records anything.
 */
export function listProviderRelayInstance(
  client: DaemonClient,
  instance: string,
  fresh = false,
  observe = false
): Promise<ReadonlyMap<string, ProviderRelayInfo> | null> {
  return finishProviderRelayInstanceListing(
    startProviderRelayInstanceListing(client, instance, fresh),
    observe
  )
}

/** Its daemon start's latest answer (full or targeted) says the daemon idle-stopped this relay. */
export function providerRelayListedIdleStopped(instance: string, relayId: string): boolean {
  return idleStoppedRelays.get(instance)?.has(relayId) === true
}

export function providerRelayInstanceReportsOutputEnded(instance: string): boolean {
  return reportsOutputEndedByInstance.get(instance) === true
}

export function forgetProviderRelayListingEntry(instance: string, relayId: string): void {
  instanceListings.get(instance)?.answer?.delete(relayId)
  const set = idleStoppedRelays.get(instance)
  if (set) {
    set.delete(relayId)
    if (set.size === 0) {
      idleStoppedRelays.delete(instance)
    }
  }
}
