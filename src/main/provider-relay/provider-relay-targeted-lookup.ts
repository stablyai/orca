import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import type { ProviderRelayInfo } from '../daemon/protocol/daemon-provider-relay-protocol'
import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import { isNewerDaemonRelayClient } from '../daemon/providers/routing/daemon-newer-protocol-relay-clients'
import { providerRelayChannel, type ProviderRelayChannel } from './provider-relay-channel'

const TARGETED_LOOKUP_TIMEOUT_MS = 3_000
export const TARGETED_LOOKUP_FRESH_MS = 2_000
export const MAX_TARGETED_CACHE_ENTRIES = 1_024

/** In-flight unsupported-relay closes coalesced per `${instance}\0${relayId}` across full and targeted lookups. */
const closingRelays = new Map<string, Promise<void>>()

function closeUnsupportedRelay(
  channel: ProviderRelayChannel,
  instance: string,
  relayId: string
): Promise<void> {
  const key = `${instance}\0${relayId}`
  const existing = closingRelays.get(key)
  if (existing) {
    return existing
  }
  const closing = channel
    .close(relayId)
    .catch(() => {})
    .then(() => undefined)
    .finally(() => {
      if (closingRelays.get(key) === closing) {
        closingRelays.delete(key)
      }
    })
  closingRelays.set(key, closing)
  return closing
}

/**
 * Ends relays this build cannot reattach (coalesced per `${instance}\0${relayId}`) and notes
 * idle-stopped chats. A newer Orca's own daemon keeps its relays for that Orca.
 */
export async function keepListedProviderRelays(
  channel: ProviderRelayChannel,
  instance: string,
  relays: readonly ProviderRelayInfo[],
  reattachableAgents: ReadonlySet<string>,
  idleStoppedThisRun: Set<string>
): Promise<void> {
  const newer = isNewerDaemonRelayClient(channel.client)
  for (const info of relays) {
    if (
      !newer &&
      !info.attached &&
      typeof info.agent === 'string' &&
      !reattachableAgents.has(info.agent)
    ) {
      await closeUnsupportedRelay(channel, instance, info.relayId)
      continue
    }
    if (!info.attached && info.chatKey && info.exit?.idleStopped) {
      idleStoppedThisRun.add(info.chatKey)
    }
  }
}

export type TargetedRelayLookupResult = {
  answered: boolean
  info: ProviderRelayInfo | null
}

type InFlightLookup = {
  lookup: Promise<{
    answered: boolean
    info: ProviderRelayInfo | null
    relays: ProviderRelayInfo[]
  }>
  kept: Promise<void> | null
  cleaning: boolean
}

type SettledLookup = {
  settledAt: number
  info: ProviderRelayInfo | null
  /** Cleanup closure for an observe-first settled entry; cleared once run. */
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
      // Defensive guard against backward wall-clock jumps.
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
    // Wall clock jumped backward: clear to preserve monotonic oldest-first insertion order.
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

/** Clears cached targeted state for a retired daemon instance. */
export function clearTargetedLookupsForInstance(instance: string): void {
  const prefix = `${instance}\0`
  for (const key of idleStoppedRelays.keys()) {
    if (key.startsWith(prefix)) {
      idleStoppedRelays.delete(key)
    }
  }
  for (const key of settledLookups.keys()) {
    if (key.startsWith(prefix)) {
      settledLookups.delete(key)
    }
  }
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

export async function lookupTargetedProviderRelay(
  client: DaemonClient,
  instance: string,
  relayId: string,
  options: {
    fresh: boolean
    observe: boolean
    beforeCleanup?: () => Promise<void> | null
    keep: (channel: ProviderRelayChannel, relays: readonly ProviderRelayInfo[]) => Promise<void>
  }
): Promise<TargetedRelayLookupResult> {
  const key = lookupKey(instance, relayId)
  const channel = providerRelayChannel(client)

  const inFlight = inFlightLookups.get(key)
  if (inFlight) {
    const result = await inFlight.lookup
    if (result.answered && !options.observe) {
      if (!inFlight.kept) {
        inFlight.cleaning = true
        inFlight.kept = (async () => {
          await options.beforeCleanup?.()
          await options.keep(channel, result.relays)
        })().finally(() => {
          inFlight.cleaning = false
        })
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
    lookup: Promise.resolve({ answered: false, info: null, relays: [] }),
    kept: null,
    cleaning: false
  }
  let answeredResult: {
    answered: boolean
    info: ProviderRelayInfo | null
    relays: ProviderRelayInfo[]
  } = { answered: false, info: null, relays: [] }

  entry.lookup = withTimeout(
    channel.list(TARGETED_LOOKUP_TIMEOUT_MS, [relayId]).catch(() => null),
    TARGETED_LOOKUP_TIMEOUT_MS,
    null
  )
    .then((result) => {
      // A reply from another start (the client reconnected) says nothing about this one.
      if (!result || (result.daemonInstance !== undefined && result.daemonInstance !== instance)) {
        return { answered: false, info: null, relays: [] }
      }
      const info = result.relays.find((item) => item.relayId === relayId) ?? null
      if (info?.exit?.idleStopped === true) {
        recordIdleStoppedRelay(key)
      }
      answeredResult = { answered: true, info, relays: result.relays }
      return answeredResult
    })
    .finally(() => {
      if (inFlightLookups.get(key) === entry) {
        inFlightLookups.delete(key)
      }
      // Cancel/disconnect settles to unanswered and is never cached as fresh.
      if (answeredResult.answered) {
        const relaysToClean = answeredResult.relays
        const deferredKeep = options.observe ? () => options.keep(channel, relaysToClean) : null
        cacheSettled(key, answeredResult.info, deferredKeep)
      }
    })

  inFlightLookups.set(key, entry)
  const resolved = await entry.lookup
  if (resolved.answered && !options.observe) {
    if (!entry.kept) {
      entry.cleaning = true
      entry.kept = (async () => {
        await options.beforeCleanup?.()
        await options.keep(channel, resolved.relays)
      })().finally(() => {
        entry.cleaning = false
      })
    }
    await entry.kept
  }
  return { answered: resolved.answered, info: resolved.info }
}
