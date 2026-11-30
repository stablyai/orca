import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import type { ProviderRelayInfo } from '../daemon/protocol/daemon-provider-relay-protocol'
import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import { providerRelayChannel, type ProviderRelayChannel } from './provider-relay-channel'

const LIST_TIMEOUT_MS = 3_000

/** One daemon start's listing, shared by every caller and fresh this long after it settles. */
const INSTANCE_LISTING_FRESH_MS = 2_000
type InstanceListing = {
  settledAt: number
  /** Only an answer is reused; an unanswered listing is asked again by the next caller. */
  answered: boolean
  listing: Promise<ReadonlyMap<string, ProviderRelayInfo> | null>
  /** The answer's cleanup, run once by the first ask that acts on it; an observer never runs it. */
  kept: Promise<void> | null
  /** Its cleanup is still running: every ask joins this listing until it ends, fresh or not. */
  cleaning: boolean
  /** The answer once it arrived, for reads that need no ask. */
  answer: ReadonlyMap<string, ProviderRelayInfo> | null
  keep: () => Promise<void>
}
/** By daemon start, or by daemon start and one relay; settled ones go after their 2 s. */
const instanceListings = new Map<string, InstanceListing>()
/** Each daemon start's listings still awaiting their answer. */
const pendingByInstance = new Map<string, number>()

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
 * neither ends relays nor records anything. `relayId` asks about that one relay alone, so one
 * chat's check costs one row; a daemon from before that filter answers with all of them.
 */
export async function listProviderRelayInstance(
  client: DaemonClient,
  instance: string,
  fresh = false,
  observe = false,
  relayId?: string
): Promise<ReadonlyMap<string, ProviderRelayInfo> | null> {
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

function instanceListing(
  client: DaemonClient,
  instance: string,
  fresh: boolean,
  named: string | undefined
): InstanceListing {
  // A relay's ask while its start already has one pending lists the whole start, which the rest of
  // that burst joins: concurrent checks of N chats cost two listings, not N.
  const relayId = pendingByInstance.has(instance) ? undefined : named
  const key = keyOf(instance, relayId)
  const cached = instanceListings.get(key)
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
    channel.list(LIST_TIMEOUT_MS, relayId).catch(() => null),
    LIST_TIMEOUT_MS,
    null
  )
    .then(async (result) => {
      // A reply from another start (the client reconnected) says nothing about this one.
      if (!result || (result.daemonInstance !== undefined && result.daemonInstance !== instance)) {
        return null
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
      } else {
        pendingByInstance.delete(instance)
      }
    })
  pendingByInstance.set(instance, (pendingByInstance.get(instance) ?? 0) + 1)
  // Only a settled answer within its 2 s is ever reused: older ones (a restarted daemon's) go.
  for (const [key, old] of instanceListings) {
    if (!old.cleaning && Date.now() - old.settledAt >= INSTANCE_LISTING_FRESH_MS) {
      instanceListings.delete(key)
    }
  }
  instanceListings.set(key, entry)
  return entry
}

/** Its daemon start's latest answer (asked by anyone) says the daemon idle-stopped this relay. */
export function providerRelayListedIdleStopped(instance: string, relayId: string): boolean {
  const answered = (key: string) => instanceListings.get(key)?.answer?.get(relayId)
  return (answered(instance) ?? answered(keyOf(instance, relayId)))?.exit?.idleStopped === true
}
