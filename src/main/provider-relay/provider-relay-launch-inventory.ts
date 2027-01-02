import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import type { ProviderRelayInfo } from '../daemon/protocol/daemon-provider-relay-protocol'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import type { ProviderRelayChannel } from './provider-relay-channel'
import { isNewerDaemonRelayClient } from '../daemon/providers/routing/daemon-newer-protocol-relay-clients'
import { serveKeptToolGrants } from '../bots/tool-relay/kept-tool-grants'
import { readProviderRelaySpawnToken } from './provider-relay-spawn-token-read'
import { scheduleProviderRelayRelist } from './provider-relay-relist'
import { listProviderRelayInstance } from './provider-relay-instance-listing'
export {
  forgetProviderRelayListingEntry,
  listProviderRelayInstance,
  providerRelayInstanceReportsOutputEnded,
  providerRelayListedIdleStopped
} from './provider-relay-instance-listing'
export { providerRelayChatsIdleStoppedThisRun } from './provider-relay-listing-cleanup'
export {
  invalidateProviderRelayLookup,
  lookupProviderRelayInstance
} from './provider-relay-targeted-lookup'
import {
  providerRelayRunAskCurrent,
  providerRelayRunAskUnfenced,
  providerRelayRunUnknown
} from './provider-relay-run-verdicts'
export {
  beginProviderRelayRunAsk,
  fenceOlderProviderRelayRunPlacements,
  forgetIdleProviderRelayRunVerdict,
  forgetProviderRelayRunVerdict,
  noteProviderRelayRunVerdict,
  providerRelayRunAskAwaitsProof,
  providerRelayRunAskCurrent,
  providerRelayRunAskProvenGone,
  providerRelayRunUnknown,
  type ProviderRelayRunGoneProof,
  type ProviderRelayRunUnknownRequirement
} from './provider-relay-run-verdicts'

import { providerRelayAgentShared } from './provider-relay-shared-agents'
import {
  keptProviderRelayAttachable,
  keptProviderRelayOutstanding
} from './provider-relay-agent-capabilities'
export {
  keptProviderRelayAttachable,
  keptProviderRelayOutstanding,
  keptProviderRelayUnread,
  providerRelayAgentOpensEnded,
  providerRelayAgentReattachable,
  providerRelayMayKeep,
  registerReattachableProviderRelayAgent
} from './provider-relay-agent-capabilities'

/** Launch waits this long for the daemon before treating its relays as unknown (not absent). */
const DAEMON_WAIT_MS = 10_000

export type KeptProviderRelay = {
  channel: ProviderRelayChannel
  info: ProviderRelayInfo
  daemonInstance?: string
  reportsOutputEnded?: boolean
}

/**
 * The relay this app will reattach for each chat: placed only once the chat's own run placement
 * named it and its daemon start listed it (or this app handed it back), never from another daemon.
 */
const listed = new Map<string, KeptProviderRelay>()
const placedAsks = new Map<string, number>()
let listing: Promise<void> | null = null
let firstListing: Promise<void> | null = null
let launchListed = false
let listedClientNonces = new WeakMap<DaemonClient, string>()
const launchListingListeners = new Set<() => void>()

export function hasLaunchProviderRelayListingSettled(): boolean {
  return launchListed
}

export function onLaunchProviderRelayListingSettled(listener: () => void): () => void {
  launchListingListeners.add(listener)
  return () => void launchListingListeners.delete(listener)
}

function notifyLaunchListingSettled(): void {
  for (const listener of launchListingListeners) {
    try {
      listener()
    } catch {}
  }
}
/** After a daemon didn't answer the launch pass, it is asked again no sooner than this. */
let retryAt = 0
const RETRY_AFTER_MS = 30_000

/** The kept agent's own spawn token, so its reattach records the identity the process carries. */
const spawnTokens = new Map<string, string>()

/** The chat's run placement named this relay and its daemon start listed it: reattach it. */
/** `ask`: the liveness ask that found it; an ask fenced off by a close, deletion or new run writes nothing. */
export async function placeKeptProviderRelay(
  chatKey: string,
  relay: KeptProviderRelay,
  ask: number
) {
  const refresh = () => {
    if (listed.get(chatKey)?.info.relayId !== relay.info.relayId) {
      return false
    }
    if (providerRelayRunAskCurrent(chatKey, ask) && ask >= (placedAsks.get(chatKey) ?? 0)) {
      listed.set(chatKey, relay)
      placedAsks.set(chatKey, ask)
      if (relay.info.exit !== null) {
        spawnTokens.delete(chatKey)
      }
    }
    return true
  }
  if (!providerRelayRunAskUnfenced(chatKey, ask) || refresh()) {
    return
  }
  // The row and its token are published together, so no ask ever sees a row whose token is pending.
  // A shared agent carries the token of whichever chat started it, never this chat's.
  const token = providerRelayAgentShared(relay.info.agent)
    ? null
    : await readProviderRelaySpawnToken(chatKey, relay.info)
  if (!providerRelayRunAskUnfenced(chatKey, ask) || refresh()) {
    return
  }
  listed.set(chatKey, relay)
  placedAsks.set(chatKey, ask)
  void (token ? spawnTokens.set(chatKey, token) : spawnTokens.delete(chatKey))
}

/** Linux only (where identity probes read it back); elsewhere the start time proves identity. */
export function keptProviderRelaySpawnToken(chatKey: string): string | null {
  const relay = listed.get(chatKey)
  return relay &&
    keptProviderRelayAttachable(relay.info, relay.reportsOutputEnded, relay.daemonInstance)
    ? (spawnTokens.get(chatKey) ?? null)
    : null
}

async function listOne(client: DaemonClient): Promise<boolean> {
  // A newer Orca's daemon is asked only by the chats whose run names it, connecting it then.
  if (isNewerDaemonRelayClient(client) && !client.isConnected()) {
    return true
  }
  const identity = client.getDaemonIdentity()
  // A disconnected client's daemon is unknown, not one without relays.
  if (!identity?.providerRelay) {
    return identity !== null
  }
  const listing = await listProviderRelayInstance(client, identity.launchNonce)
  // An agent this start keeps carries a tool grant: its front is served from now on.
  serveKeptToolGrants(listing?.values() ?? [])
  if (listing !== null) {
    listedClientNonces.set(client, identity.launchNonce)
  }
  return listing !== null
}

/** A daemon kept only for its chats stops once they end; nothing else lists it while the app runs. */
export async function listRetainedDaemonRelays(clients: readonly DaemonClient[]): Promise<void> {
  const retained = clients.filter((client) => client.getDaemonIdentity()?.retainedForChats)
  await Promise.all(retained.map(listOne))
}

/**
 * Once per launch, every daemon's relays: ends the ones this build can't reattach and notes chats
 * whose detached agent was idle-stopped. It decides no chat's liveness; only a chat's own run
 * placement and its daemon start do. A daemon that didn't answer is asked again after 30 s.
 */
export function listKeptProviderRelays(clients: () => Promise<DaemonClient[]>): Promise<void> {
  if (!listing && !launchListed && Date.now() >= retryAt) {
    listing = (async () => {
      const all = await withTimeout(
        clients().catch(() => null),
        DAEMON_WAIT_MS,
        null
      )
      const answered = all ? await Promise.all(all.map(listOne)) : [false]
      if (answered.includes(false)) {
        retryAt = Date.now() + RETRY_AFTER_MS
        scheduleProviderRelayRelist(RETRY_AFTER_MS, () => {
          retryAt = 0
          void listKeptProviderRelays(clients)
        })
      } else {
        launchListed = true
        notifyLaunchListingSettled()
      }
      listing = null
    })()
    firstListing ??= listing
  }
  return firstListing ?? Promise.resolve()
}

export function keptProviderRelay(chatKey: string): KeptProviderRelay | undefined {
  return listed.get(chatKey)
}

/** True once every current daemon start has answered the relay listing. */
export async function areKeptProviderRelaysListed(
  clients: readonly DaemonClient[]
): Promise<boolean> {
  await listKeptProviderRelays(() => Promise.resolve([...clients]))
  if (!launchListed) {
    return false
  }
  const unlisted = clients.filter((client) => {
    const id = client.getDaemonIdentity()
    return !id || (id.providerRelay && listedClientNonces.get(client) !== id.launchNonce)
  })
  if (unlisted.length > 0 && (await Promise.all(unlisted.map(listOne))).includes(false)) {
    return false
  }
  return clients.every((client) => {
    const id = client.getDaemonIdentity()
    return id !== null && (!id.providerRelay || listedClientNonces.get(client) === id.launchNonce)
  })
}

export function rememberKeptProviderRelay(chatKey: string, relay: KeptProviderRelay): void {
  listed.set(chatKey, relay)
  placedAsks.delete(chatKey)
}

/** The chat's run isn't kept (or isn't relayed): no relay of another daemon or run is reattached. */
export function forgetListedProviderRelayChat(chatKey: string): void {
  listed.delete(chatKey)
  placedAsks.delete(chatKey)
  spawnTokens.delete(chatKey)
}

export function forgetKeptProviderRelay(chatKey: string, relay: KeptProviderRelay): void {
  if (listed.get(chatKey)?.info.relayId === relay.info.relayId) {
    listed.delete(chatKey)
    placedAsks.delete(chatKey)
    spawnTokens.delete(chatKey)
  }
}

/** The pid of the chat's attachable kept agent, until this app reattaches it. */
export function keptRunningProviderRelayPid(chatKey: string): number | null {
  const relay = keptProviderRelay(chatKey)
  return relay &&
    keptProviderRelayAttachable(relay.info, relay.reportsOutputEnded, relay.daemonInstance)
    ? relay.info.pid
    : null
}

/** Chats whose agent this app reattached from the last run; it stays true after that agent ends. */
const reattachedFromLastRun = new Set<string>()

export function noteProviderRelayReattachedFromLastRun(chatKey: string): void {
  reattachedFromLastRun.add(chatKey)
}

/**
 * The last run's writer for this chat was kept, not stopped by its quit: still held by the daemon,
 * or reattached by this app (even if a Stop has ended it since), or its daemon start can't say yet.
 * Its turns ended here, never by quit.
 */
export function providerRelayKeptFromLastRun(chatKey: string): boolean {
  const relay = keptProviderRelay(chatKey)
  return (
    reattachedFromLastRun.has(chatKey) ||
    providerRelayRunUnknown(chatKey) ||
    (relay !== undefined &&
      (keptProviderRelayOutstanding(relay.info) ||
        keptProviderRelayAttachable(relay.info, relay.reportsOutputEnded, relay.daemonInstance)))
  )
}
