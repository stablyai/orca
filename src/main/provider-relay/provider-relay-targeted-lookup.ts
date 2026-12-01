import { readFile } from 'node:fs/promises'
import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import type { ProviderRelayInfo } from '../daemon/protocol/daemon-provider-relay-protocol'
import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import { spawnTokenFromEnvironBlock } from '../runtime/agent-session/ownership/agent-session-spawn-token-readback'
import { providerRelayChannel, type ProviderRelayChannel } from './provider-relay-channel'

/** One token read in flight per chat and relay, however many asks overlap it. */
const tokenReads = new Map<string, { relayId: string; read: Promise<string | null> }>()

export function sharedProviderRelayTokenRead(
  chatKey: string,
  info: ProviderRelayInfo
): Promise<string | null> {
  const inFlight = tokenReads.get(chatKey)
  if (inFlight?.relayId === info.relayId) {
    return inFlight.read
  }
  const read =
    info.pid !== null && info.exit === null && process.platform === 'linux'
      ? readFile(`/proc/${info.pid}/environ`, 'utf-8').then(spawnTokenFromEnvironBlock, () => null)
      : Promise.resolve(null)
  const entry = { relayId: info.relayId, read }
  tokenReads.set(chatKey, entry)
  void entry.read.finally(() => {
    if (tokenReads.get(chatKey) === entry) {
      tokenReads.delete(chatKey)
    }
  })
  return entry.read
}

const LIST_TIMEOUT_MS = 3_000
const INSTANCE_LISTING_FRESH_MS = 2_000

type RelayLookupEntry = {
  settledAt: number
  answered: boolean
  listing: Promise<ReadonlyMap<string, ProviderRelayInfo> | null>
  kept: Promise<void> | null
  cleaning: boolean
  keep: () => Promise<void>
}

/** Targeted single-relay lookups, coalesced and cached within INSTANCE_LISTING_FRESH_MS. */
const relayLookups = new Map<string, RelayLookupEntry>()
/** Relays observed idle-stopped via targeted lookup. */
const idleStoppedRelays = new Set<string>()
const lookupKey = (instance: string, relayId: string) => `${instance}\0${relayId}`

export function providerRelayTargetedIdleStopped(instance: string, relayId: string): boolean {
  return idleStoppedRelays.has(lookupKey(instance, relayId))
}

/**
 * Targeted O(1) lookup for one recorded relay on one daemon start; null when it didn't answer.
 * Queries `channel.list` filtered to `[relayId]` so single-chat liveness checks never inventory
 * unrelated relays.
 */
export async function targetedProviderRelayLookup(
  client: DaemonClient,
  instance: string,
  relayId: string,
  fresh: boolean,
  observe: boolean,
  keepRelays: (channel: ProviderRelayChannel, relays: readonly ProviderRelayInfo[]) => Promise<void>
): Promise<{ info: ProviderRelayInfo | null } | null> {
  const entry = getOrStartLookup(client, instance, relayId, fresh, keepRelays)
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
  return listing ? { info: listing.get(relayId) ?? null } : null
}

function getOrStartLookup(
  client: DaemonClient,
  instance: string,
  relayId: string,
  fresh: boolean,
  keepRelays: (channel: ProviderRelayChannel, relays: readonly ProviderRelayInfo[]) => Promise<void>
): RelayLookupEntry {
  const key = lookupKey(instance, relayId)
  const cached = relayLookups.get(key)
  if (
    cached &&
    (cached.settledAt === Number.POSITIVE_INFINITY ||
      cached.cleaning ||
      (!fresh && cached.answered && Date.now() - cached.settledAt < INSTANCE_LISTING_FRESH_MS))
  ) {
    return cached
  }
  const channel = providerRelayChannel(client)
  const entry: RelayLookupEntry = {
    settledAt: Number.POSITIVE_INFINITY,
    answered: false,
    listing: Promise.resolve(null),
    kept: null,
    cleaning: false,
    keep: async () => {}
  }
  entry.listing = withTimeout(
    channel.list(LIST_TIMEOUT_MS, [relayId]).catch(() => null),
    LIST_TIMEOUT_MS,
    null
  )
    .then(async (result) => {
      if (!result || (result.daemonInstance !== undefined && result.daemonInstance !== instance)) {
        return null
      }
      const matched = result.relays.find((info) => info.relayId === relayId)
      if (matched?.exit?.idleStopped === true) {
        idleStoppedRelays.add(key)
      }
      entry.keep = () => keepRelays(channel, result.relays)
      entry.answered = true
      return matched ? new Map([[matched.relayId, matched]]) : new Map()
    })
    .finally(() => {
      entry.settledAt = Date.now()
    })
  for (const [oldKey, old] of relayLookups) {
    if (!old.cleaning && Date.now() - old.settledAt >= INSTANCE_LISTING_FRESH_MS) {
      relayLookups.delete(oldKey)
    }
  }
  relayLookups.set(key, entry)
  return entry
}
