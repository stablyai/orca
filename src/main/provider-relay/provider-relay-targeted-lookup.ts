import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import {
  RELAY_LIST_NAMED_MAX,
  type ProviderRelayInfo
} from '../daemon/protocol/daemon-provider-relay-protocol'
import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import { providerRelayChannel, type ProviderRelayChannel } from './provider-relay-channel'

const TARGETED_LOOKUP_TIMEOUT_MS = 3_000
export const TARGETED_LOOKUP_FRESH_MS = 2_000
export const MAX_TARGETED_CACHE_ENTRIES = 1_024

export type TargetedRelayLookupResult = {
  answered: boolean
  info: ProviderRelayInfo | null
}

type InFlightLookup = {
  lookup: Promise<{
    answered: boolean
    info: ProviderRelayInfo | null
    relays: ProviderRelayInfo[]
    unfiltered: boolean
  }>
  kept: Promise<void> | null
  cleaned: boolean
}

type SettledLookup = {
  settledAt: number
  info: ProviderRelayInfo | null
  /** Cleanup closure for an observe-first targeted entry; cleared once run. */
  keep: (() => Promise<void>) | null
  kept: Promise<void> | null
}

const inFlightLookups = new Map<string, InFlightLookup>()
/** Insertion-ordered by monotonic settlement timestamp; head pruning stops at the first fresh entry. */
const settledLookups = new Map<string, SettledLookup>()
/** Bounded LRU of relays reported idle-stopped by targeted lookups, keyed by `${instance}\0${relayId}`. */
const idleStoppedRelays = new Map<string, true>()

let lastSettledClockMs = 0

function lookupKey(instance: string, relayId: string): string {
  return `${instance}\0${relayId}`
}

function recordIdleStoppedRelay(key: string): void {
  if (idleStoppedRelays.has(key)) {
    idleStoppedRelays.delete(key)
  } else if (idleStoppedRelays.size >= MAX_TARGETED_CACHE_ENTRIES) {
    const oldest = idleStoppedRelays.keys().next().value
    if (oldest !== undefined) {
      idleStoppedRelays.delete(oldest)
    }
  }
  idleStoppedRelays.set(key, true)
}

function pruneExpiredHead(now: number): void {
  for (const [oldKey, old] of settledLookups) {
    if (old.settledAt > now) {
      settledLookups.delete(oldKey)
      continue
    }
    if (now - old.settledAt < TARGETED_LOOKUP_FRESH_MS) {
      break
    }
    settledLookups.delete(oldKey)
  }
}

function cacheSettled(
  key: string,
  info: ProviderRelayInfo | null,
  keep: (() => Promise<void>) | null
): void {
  const now = Date.now()
  if (now < lastSettledClockMs) {
    settledLookups.clear()
  }
  lastSettledClockMs = now
  settledLookups.delete(key)
  settledLookups.set(key, { settledAt: now, info, keep, kept: null })
  while (settledLookups.size > MAX_TARGETED_CACHE_ENTRIES) {
    const oldest = settledLookups.keys().next().value
    if (oldest === undefined) {
      break
    }
    settledLookups.delete(oldest)
  }
}

export function isTargetedRelayIdleStopped(instance: string, relayId: string): boolean {
  return idleStoppedRelays.has(lookupKey(instance, relayId))
}

export function targetedLookupCacheSizes(): {
  inFlight: number
  settled: number
  idleStopped: number
} {
  return {
    inFlight: inFlightLookups.size,
    settled: settledLookups.size,
    idleStopped: idleStoppedRelays.size
  }
}

type TargetedLookupOptions = {
  fresh: boolean
  observe: boolean
  beforeCleanup?: () => Promise<void> | null
  onUnfilteredListing?: (
    channel: ProviderRelayChannel,
    relays: readonly ProviderRelayInfo[]
  ) => Promise<void>
  keep: (channel: ProviderRelayChannel, relays: readonly ProviderRelayInfo[]) => Promise<void>
}

export async function lookupTargetedProviderRelay(
  client: DaemonClient,
  instance: string,
  relayId: string,
  options: TargetedLookupOptions
): Promise<TargetedRelayLookupResult> {
  const key = lookupKey(instance, relayId)
  const channel = providerRelayChannel(client)

  const inFlight = inFlightLookups.get(key)
  if (inFlight) {
    const result = await inFlight.lookup
    if (result.answered && !options.observe && !result.unfiltered) {
      if (!inFlight.kept) {
        inFlight.cleaned = true
        inFlight.kept = (async () => {
          await options.beforeCleanup?.()
          await options.keep(channel, result.relays)
        })()
      }
      await inFlight.kept
    }
    return { answered: result.answered, info: result.info }
  }

  const now = Date.now()
  pruneExpiredHead(now)

  if (!options.fresh) {
    const settled = settledLookups.get(key)
    if (settled && settled.settledAt <= now && now - settled.settledAt < TARGETED_LOOKUP_FRESH_MS) {
      if (!options.observe && settled.keep) {
        if (!settled.kept) {
          const runKeep = settled.keep
          settled.kept = (async () => {
            await options.beforeCleanup?.()
            await runKeep()
          })().finally(() => {
            settled.keep = null
          })
        }
        await settled.kept
      }
      return { answered: true, info: settled.info }
    }
  }

  const entry: InFlightLookup = {
    lookup: Promise.resolve({ answered: false, info: null, relays: [], unfiltered: false }),
    kept: null,
    cleaned: false
  }
  entry.lookup = withTimeout(
    channel.list(TARGETED_LOOKUP_TIMEOUT_MS, [relayId]).catch(() => null),
    TARGETED_LOOKUP_TIMEOUT_MS,
    null
  ).then((result) => {
    if (!result || (result.daemonInstance !== undefined && result.daemonInstance !== instance)) {
      return { answered: false, info: null, relays: [], unfiltered: false }
    }
    const info = result.relays.find((item) => item.relayId === relayId) ?? null
    if (info?.exit?.idleStopped === true) {
      recordIdleStoppedRelay(key)
    }
    // An older daemon that ignored `relayIds` returned its full inventory.
    const unfiltered = result.relays.some((item) => item.relayId !== relayId)
    return { answered: true, info, relays: result.relays, unfiltered }
  })

  inFlightLookups.set(key, entry)
  try {
    const resolved = await entry.lookup
    if (resolved.answered) {
      if (resolved.unfiltered && options.onUnfilteredListing) {
        await options.onUnfilteredListing(channel, resolved.relays)
        cacheSettled(key, resolved.info, null)
      } else {
        if (!options.observe && !entry.kept) {
          entry.cleaned = true
          entry.kept = (async () => {
            await options.beforeCleanup?.()
            await options.keep(channel, resolved.relays)
          })()
        }
        if (entry.kept) {
          await entry.kept
        }
        const deferredKeep =
          !entry.cleaned && resolved.info ? () => options.keep(channel, [resolved.info!]) : null
        cacheSettled(key, resolved.info, deferredKeep)
      }
    }
    return { answered: resolved.answered, info: resolved.info }
  } finally {
    if (inFlightLookups.get(key) === entry) {
      inFlightLookups.delete(key)
    }
  }
}

/** Prefetches a batch of relay IDs on one daemon in <= RELAY_LIST_NAMED_MAX chunks into `settledLookups`. */
export async function lookupTargetedProviderRelayBatch(
  client: DaemonClient,
  instance: string,
  relayIds: readonly string[],
  options: Omit<TargetedLookupOptions, 'fresh'>
): Promise<boolean> {
  if (relayIds.length === 0) {
    return true
  }
  const channel = providerRelayChannel(client)
  const unique = [...new Set(relayIds)]
  let allAnswered = true
  for (let at = 0; at < unique.length; at += RELAY_LIST_NAMED_MAX) {
    const chunk = unique.slice(at, at + RELAY_LIST_NAMED_MAX)
    const wanted = new Set(chunk)
    const result = await withTimeout(
      channel.list(TARGETED_LOOKUP_TIMEOUT_MS, chunk).catch(() => null),
      TARGETED_LOOKUP_TIMEOUT_MS,
      null
    )
    if (!result || (result.daemonInstance !== undefined && result.daemonInstance !== instance)) {
      allAnswered = false
      continue
    }
    const unfiltered = result.relays.some((item) => !wanted.has(item.relayId))
    if (unfiltered && options.onUnfilteredListing) {
      await options.onUnfilteredListing(channel, result.relays)
      return true
    }
    const byId = new Map(result.relays.map((item) => [item.relayId, item]))
    if (!options.observe) {
      await options.beforeCleanup?.()
      await options.keep(channel, result.relays)
    }
    for (const id of chunk) {
      const info = byId.get(id) ?? null
      const key = lookupKey(instance, id)
      if (info?.exit?.idleStopped === true) {
        recordIdleStoppedRelay(key)
      }
      const deferredKeep = options.observe && info ? () => options.keep(channel, [info]) : null
      cacheSettled(key, info, deferredKeep)
    }
  }
  return allAnswered
}
