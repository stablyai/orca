import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import type {
  ProviderRelayInfo,
  ProviderRelayListResult
} from '../daemon/protocol/daemon-provider-relay-protocol'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { providerRelayChannel, type ProviderRelayChannel } from './provider-relay-channel'
import { forgetProviderRelayOutputEnded } from './provider-relay-agent-capabilities'
import { keepListedProviderRelays } from './provider-relay-listing-cleanup'
import {
  bumpProviderRelayListingEpoch,
  currentProviderRelayListingEpoch,
  providerRelayListingInvalidatedSince,
  touchBoundedEntry
} from './provider-relay-listing-epochs'

export { currentProviderRelayListingEpoch, providerRelayListingInvalidatedSince }

export const RELAY_LIST_TIMEOUT_MS = 3_000
/** One daemon start's listing, shared by every caller and fresh this long after it settles. */
const INSTANCE_LISTING_FRESH_MS = 2_000

export type InstanceListing = {
  settledAt: number
  /** Only an answer is reused; an unanswered listing is asked again by the next caller. */
  answered: boolean
  /** This daemon emits `outputEnded` on finished relays (`closesFinishedRelays: true`). */
  reportsOutputEnded: boolean
  /** Reply authenticated the requested daemon start (`daemonInstance === instance` and hello matches). */
  sameStart?: boolean
  listing: Promise<ReadonlyMap<string, ProviderRelayInfo> | null>
  /** The answer's cleanup, run once by the first ask that acts on it; an observer never runs it. */
  kept: Promise<void> | null
  /** Its cleanup is still running: every ask joins this listing until it ends, fresh or not. */
  cleaning: boolean
  /** Marked stale by an instance/global invalidation so callers re-query the daemon fresh. */
  invalidated?: boolean
  /** Listing epoch snapshot when this entry began; per-relay invalidations after it bypass only those relays. */
  startedAtEpoch: number
  /** The answer once it arrived, for reads that need no ask. */
  answer: Map<string, ProviderRelayInfo> | null
  keep: () => Promise<void>
}

type RelayIdFilterSupport = 'supported' | 'unsupported'

/** By daemon start; bounded by the daemons this app has talked to. */
const instanceListings = new Map<string, InstanceListing>()
/** Relays whose latest full or targeted listing reported `exit.idleStopped === true`. */
const idleStoppedRelays = new Map<string, Set<string>>()
/** Whether a daemon start honors `relayIds` on `relayList` (absent = not yet observed). */
const relayIdFilterSupport = new Map<string, RelayIdFilterSupport>()
/** Latest `closesFinishedRelays` observed for each daemon start. */
const reportsOutputEndedByInstance = new Map<string, boolean>()
/** Latest answered relay map per daemon start, retained past the 2s freshness TTL for in-memory checks. */
const latestAnsweredRelaysByInstance = new Map<string, Map<string, ProviderRelayInfo>>()
const listingChangedListeners = new Set<() => void>()

function notifyListingChanged(): void {
  for (const listener of listingChangedListeners) {
    try {
      listener()
    } catch {}
  }
}

export function onProviderRelayListingChanged(listener: () => void): () => void {
  listingChangedListeners.add(listener)
  return () => void listingChangedListeners.delete(listener)
}

export function hasAnyAnsweredProviderRelays(): boolean {
  for (const relays of latestAnsweredRelaysByInstance.values()) {
    if (relays.size > 0) {
      return true
    }
  }
  return false
}

/** In-memory lookup against a daemon start's latest answered relay listing; undefined if unanswered. */
export function peekAnsweredProviderRelay(
  instance: string,
  relayId: string
): { info: ProviderRelayInfo | null; reportsOutputEnded: boolean } | undefined {
  const relays = latestAnsweredRelaysByInstance.get(instance)
  if (!relays) {
    return undefined
  }
  return {
    info: relays.get(relayId) ?? null,
    reportsOutputEnded: reportsOutputEndedByInstance.get(instance) ?? false
  }
}

function isExpiredListing(entry: InstanceListing, now: number): boolean {
  return !entry.cleaning && now - entry.settledAt >= INSTANCE_LISTING_FRESH_MS
}

export function invalidateProviderRelayInstanceListing(instance?: string, relayId?: string): void {
  bumpProviderRelayListingEpoch(instance, relayId)
  const keys = instance !== undefined ? [instance] : [...instanceListings.keys()]
  const now = Date.now()
  for (const key of keys) {
    const entry = instanceListings.get(key)
    if (!entry) {
      continue
    }
    if (relayId === undefined) {
      entry.invalidated = true
      instanceListings.delete(key)
    } else if (isExpiredListing(entry, now)) {
      instanceListings.delete(key)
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
  touchBoundedEntry(relayIdFilterSupport, instance, support)
}

export function currentProviderRelayInstanceListing(instance: string): InstanceListing | undefined {
  return instanceListings.get(instance)
}

function noteReportsOutputEnded(instance: string, reportsOutputEnded: boolean): void {
  touchBoundedEntry(reportsOutputEndedByInstance, instance, reportsOutputEnded)
}

function replaceIdleStoppedRelays(instance: string, relays: readonly ProviderRelayInfo[]): void {
  const stopped = new Set<string>()
  for (const info of relays) {
    if (info.exit?.idleStopped === true) {
      stopped.add(info.relayId)
    }
  }
  if (stopped.size > 0) {
    touchBoundedEntry(idleStoppedRelays, instance, stopped)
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
  if (
    epochBefore !== undefined &&
    providerRelayListingInvalidatedSince(epochBefore, instance, relayId)
  ) {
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
    touchBoundedEntry(idleStoppedRelays, instance, set)
  } else {
    if (!info) {
      forgetProviderRelayOutputEnded(instance, relayId)
    }
    const set = idleStoppedRelays.get(instance)
    if (set) {
      set.delete(relayId)
      if (set.size === 0) {
        idleStoppedRelays.delete(instance)
      }
    }
  }
  const latest = latestAnsweredRelaysByInstance.get(instance)
  if (latest) {
    if (info) {
      latest.set(relayId, info)
    } else {
      latest.delete(relayId)
    }
    notifyListingChanged()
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
    if (key !== keepInstance && isExpiredListing(old, now)) {
      instanceListings.delete(key)
    }
  }
}

export function reusableProviderRelayInstanceListing(
  instance: string,
  fresh: boolean,
  relayId?: string
): InstanceListing | null {
  const cached = instanceListings.get(instance)
  if (
    cached &&
    !(
      relayId !== undefined &&
      providerRelayListingInvalidatedSince(cached.startedAtEpoch, instance, relayId)
    ) &&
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
  fresh: boolean,
  relayId?: string
): InstanceListing {
  const reusable = reusableProviderRelayInstanceListing(instance, fresh, relayId)
  if (reusable) {
    return reusable
  }
  const channel = providerRelayChannel(client)
  const startedEpoch = currentProviderRelayListingEpoch()
  const entry: InstanceListing = {
    settledAt: Number.POSITIVE_INFINITY,
    answered: false,
    reportsOutputEnded: reportsOutputEndedByInstance.get(instance) ?? false,
    listing: Promise.resolve(null),
    kept: null,
    cleaning: false,
    startedAtEpoch: startedEpoch,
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
      entry.sameStart =
        result.daemonInstance === instance && client.getDaemonIdentity()?.launchNonce === instance
      noteReportsOutputEnded(instance, entry.reportsOutputEnded)
      replaceIdleStoppedRelays(instance, result.relays)
      entry.answer = new Map(result.relays.map((info) => [info.relayId, info]))
      touchBoundedEntry(latestAnsweredRelaysByInstance, instance, new Map(entry.answer))
      notifyListingChanged()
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
  epochBefore?: number,
  sameStart = false
): InstanceListing {
  const reportsOutputEnded = result.closesFinishedRelays === true
  const startedAtEpoch = epochBefore ?? currentProviderRelayListingEpoch()
  const invalidated =
    epochBefore !== undefined && providerRelayListingInvalidatedSince(epochBefore, instance)
  const answer = new Map(result.relays.map((info) => [info.relayId, info]))
  const entry: InstanceListing = {
    settledAt: Date.now(),
    answered: true,
    reportsOutputEnded,
    sameStart,
    listing: Promise.resolve(answer),
    kept: null,
    cleaning: false,
    startedAtEpoch,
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
    touchBoundedEntry(latestAnsweredRelaysByInstance, instance, new Map(answer))
    notifyListingChanged()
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
  const dropped = latestAnsweredRelaysByInstance.get(instance)?.delete(relayId) === true
  forgetProviderRelayOutputEnded(instance, relayId)
  const set = idleStoppedRelays.get(instance)
  if (set) {
    set.delete(relayId)
    if (set.size === 0) {
      idleStoppedRelays.delete(instance)
    }
  }
  if (dropped) {
    notifyListingChanged()
  }
}
