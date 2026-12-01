import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import type { ProviderRelayInfo } from '../daemon/protocol/daemon-provider-relay-protocol'
import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import { mapWithConcurrency } from '../../shared/concurrency/map-with-concurrency'
import type { ProviderRelayChannel } from './provider-relay-channel'
import { readFile } from 'node:fs/promises'
import { isNewerDaemonRelayClient } from '../daemon/providers/routing/daemon-newer-protocol-relay-clients'
import { spawnTokenFromEnvironBlock } from '../runtime/agent-session/ownership/agent-session-spawn-token-readback'
import { serveKeptToolGrants } from '../bots/tool-relay/kept-tool-grants'
import { scheduleProviderRelayRelist } from './provider-relay-relist'
import { keptProviderRelayUnread, rememberLaunchListing } from './provider-relay-launch-listing'
import {
  installProviderRelayListingCleanup,
  listProviderRelayInstance
} from './provider-relay-instance-listing'
export { keptProviderRelayUnread }
export {
  listProviderRelayInstance,
  providerRelayListedIdleStopped
} from './provider-relay-instance-listing'
import { providerRelayRunAskUnfenced, providerRelayRunUnknown } from './provider-relay-run-verdicts'
export {
  beginProviderRelayRunAsk,
  forgetIdleProviderRelayRunVerdict,
  forgetProviderRelayRunVerdict,
  noteProviderRelayRunVerdict,
  providerRelayRunAskAwaitsProof,
  providerRelayRunAskCurrent,
  providerRelayRunUnknown
} from './provider-relay-run-verdicts'

import {
  providerRelayAgentShared,
  registerSharedProviderRelayAgent,
  type SharedProviderRelayAgent
} from './provider-relay-shared-agents'
/** Launch waits this long for the daemon before treating its relays as unknown (not absent). */
const DAEMON_WAIT_MS = 10_000

export type KeptProviderRelay = { channel: ProviderRelayChannel; info: ProviderRelayInfo }

/**
 * The relay this app will reattach for each chat: placed only once the chat's own run placement
 * named it and its daemon start listed it (or this app handed it back), never from another daemon.
 */
const listed = new Map<string, KeptProviderRelay>()
let listing: Promise<void> | null = null
let firstListing: Promise<void> | null = null
let launchListed = false
/** After a daemon didn't answer the launch pass, it is asked again no sooner than this. */
let retryAt = 0
const RETRY_AFTER_MS = 30_000

/** Chats whose detached agent the daemon idle-stopped: it stops only work that had ended, so
 *  nothing of theirs was cut and restart offers leave them alone. */
const idleStoppedThisRun = new Set<string>()

/** The kept agent's own spawn token, so its reattach records the identity the process carries. */
const spawnTokens = new Map<string, string>()

/** Agent integrations this build can reattach; a relay of any other is ended at launch. */
const reattachableAgents = new Set<string>()

/** Integrations whose open works on an ended agent: handed one once, to show its unread output. */
const opensEndedAgents = new Set<string>()

/** Chat providers (record `provider`) whose agent can be kept: only their chats wait on a listing. */
const keepableProviders = new Set<string>()

export function registerReattachableProviderRelayAgent(
  agent: string,
  options: {
    opensEnded?: boolean
    provider?: string
    /** One agent serves many chats; it hears a chat (deleted) that no longer wants its part. */
    shared?: SharedProviderRelayAgent
  } = {}
): void {
  reattachableAgents.add(agent)
  if (options.provider) {
    keepableProviders.add(options.provider)
  }
  if (options.opensEnded) {
    opensEndedAgents.add(agent)
  }
  if (options.shared) {
    registerSharedProviderRelayAgent(agent, options.shared)
  }
}

export function providerRelayAgentReattachable(agent: string): boolean {
  return reattachableAgents.has(agent)
}

export function providerRelayAgentOpensEnded(agent: string | null): boolean {
  return agent !== null && opensEndedAgents.has(agent)
}

/**
 * Its agent still runs, or ended with unread output its integration can open an ended agent to
 * show. Any other ended agent can't answer a reattach's open: its chat recovers as ended.
 */
export function keptProviderRelayOutstanding(info: ProviderRelayInfo): boolean {
  return (
    info.exit === null ||
    (providerRelayAgentOpensEnded(info.agent) && keptProviderRelayUnread(info))
  )
}

/** Outstanding, with a process to attach to. */
export function keptProviderRelayAttachable(
  info: ProviderRelayInfo
): info is ProviderRelayInfo & { pid: number } {
  return info.pid !== null && keptProviderRelayOutstanding(info)
}

/**
 * A relay someone else is attached to belongs to another running app. One this build can't
 * reattach (left by a newer build on this build's daemon) is ended, so its chat recovers as today
 * and never gets a second agent beside the kept one. A newer Orca's own daemon keeps it instead:
 * its chat's run gate finds it kept and refuses with the update message.
 */
async function keep(channel: ProviderRelayChannel, relays: readonly ProviderRelayInfo[]) {
  // A newer Orca's daemon keeps its own integrations' agents for that Orca, not for this build to end.
  const newer = isNewerDaemonRelayClient(channel.client)
  const ending: ProviderRelayInfo[] = []
  for (const info of relays) {
    // A daemon from before agents were named lists none (undefined): its relays stay listed.
    if (
      !newer &&
      !info.attached &&
      typeof info.agent === 'string' &&
      !reattachableAgents.has(info.agent)
    ) {
      if (!endingRelays.has(info.relayId)) {
        ending.push(info)
      }
      continue
    }
    // A shared server's key names no chat: only a chat's own agent marks it idle-stopped.
    if (
      !info.attached &&
      info.chatKey &&
      info.exit?.idleStopped &&
      !providerRelayAgentShared(info.agent)
    ) {
      idleStoppedThisRun.add(info.chatKey)
    }
  }
  endUnsupported(channel, ending)
}

/** Relays being ended for an agent this build can't reattach, by relay id, then by chat. */
const endingRelays = new Set<string>()
const endingChats = new Map<string, Promise<void>>()
const END_CONCURRENCY = 8

/**
 * Ends them beside the listing, a few at a time, so the chats this build does reattach never wait
 * on them. Each chat's own next launch waits for its old agent's end instead: never two agents.
 */
function endUnsupported(channel: ProviderRelayChannel, ending: readonly ProviderRelayInfo[]): void {
  if (ending.length === 0) {
    return
  }
  const settle = new Map<string, () => void>()
  for (const info of ending) {
    endingRelays.add(info.relayId)
    const ended = new Promise<void>((resolve) => settle.set(info.relayId, resolve))
    const before = endingChats.get(info.chatKey)
    const chat = before ? Promise.all([before, ended]).then(() => {}) : ended
    endingChats.set(info.chatKey, chat)
    void chat.then(() => {
      if (endingChats.get(info.chatKey) === chat) {
        endingChats.delete(info.chatKey)
      }
    })
  }
  void mapWithConcurrency(ending, END_CONCURRENCY, async (info) => {
    await channel.close(info.relayId).catch(() => {})
    endingRelays.delete(info.relayId)
    settle.get(info.relayId)?.()
  })
}

/** Settles once this chat's agent from an integration this build can't reattach has ended. */
export function unsupportedProviderRelayEnded(chatKey: string): Promise<void> | undefined {
  return endingChats.get(chatKey)
}

installProviderRelayListingCleanup(keep)

/** The chat's run placement named this relay and its daemon start listed it: reattach it. */
/** `ask`: the liveness ask that found it; an ask fenced off by a close, deletion or new run writes nothing. */
export async function placeKeptProviderRelay(
  chatKey: string,
  relay: KeptProviderRelay,
  ask: number
) {
  const placed = () => listed.get(chatKey)?.info.relayId === relay.info.relayId
  if (!providerRelayRunAskUnfenced(chatKey, ask) || placed()) {
    return
  }
  // The row and its token are published together, so no ask ever sees a row whose token is pending.
  // A shared agent carries the token of whichever chat started it, never this chat's.
  const token = providerRelayAgentShared(relay.info.agent)
    ? null
    : await sharedTokenRead(chatKey, relay.info)
  if (!providerRelayRunAskUnfenced(chatKey, ask) || placed()) {
    return
  }
  listed.set(chatKey, relay)
  if (token) {
    spawnTokens.set(chatKey, token)
  } else {
    spawnTokens.delete(chatKey)
  }
}

/** One token read in flight per chat and relay, however many asks overlap it. */
const tokenReads = new Map<string, { relayId: string; read: Promise<string | null> }>()

function sharedTokenRead(chatKey: string, info: ProviderRelayInfo): Promise<string | null> {
  const inFlight = tokenReads.get(chatKey)
  if (inFlight?.relayId === info.relayId) {
    return inFlight.read
  }
  const entry = {
    relayId: info.relayId,
    read: info.pid !== null && info.exit === null ? readSpawnToken(info.pid) : Promise.resolve(null)
  }
  tokenReads.set(chatKey, entry)
  void entry.read.finally(() => {
    if (tokenReads.get(chatKey) === entry) {
      tokenReads.delete(chatKey)
    }
  })
  return entry.read
}

async function readSpawnToken(pid: number): Promise<string | null> {
  if (process.platform !== 'linux') {
    return null
  }
  return readFile(`/proc/${pid}/environ`, 'utf-8').then(spawnTokenFromEnvironBlock, () => null)
}

/** Linux only (where identity probes read it back); elsewhere the start time proves identity. */
export function keptProviderRelaySpawnToken(chatKey: string): string | null {
  return listed.has(chatKey) ? (spawnTokens.get(chatKey) ?? null) : null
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
  const nonce = identity.launchNonce
  const listing = rememberLaunchListing(nonce, await listProviderRelayInstance(client, nonce))
  // An agent this start keeps carries a tool grant: its front is served from now on.
  serveKeptToolGrants(listing?.values() ?? [])
  return listing !== null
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
      }
      listing = null
    })()
    firstListing ??= listing
  }
  return firstListing ?? Promise.resolve()
}

/** Only a local chat of a keepable provider that had an agent at its last run can have one kept. */
export function providerRelayMayKeep(provider: string, ownerOnLocalHost: boolean): boolean {
  return ownerOnLocalHost && process.platform !== 'win32' && keepableProviders.has(provider)
}

export function providerRelayChatsIdleStoppedThisRun(): ReadonlySet<string> {
  return idleStoppedThisRun
}

export function keptProviderRelay(chatKey: string): KeptProviderRelay | undefined {
  return listed.get(chatKey)
}

export function rememberKeptProviderRelay(chatKey: string, relay: KeptProviderRelay): void {
  listed.set(chatKey, relay)
}

/** The chat's run isn't kept (or isn't relayed): no relay of another daemon or run is reattached. */
export function forgetListedProviderRelayChat(chatKey: string): void {
  listed.delete(chatKey)
  spawnTokens.delete(chatKey)
}

export function forgetKeptProviderRelay(chatKey: string, relay: KeptProviderRelay): void {
  if (listed.get(chatKey) === relay) {
    listed.delete(chatKey)
    spawnTokens.delete(chatKey)
  }
}

/** The pid of the chat's agent the daemon kept running, until this app reattaches it. */
export function keptRunningProviderRelayPid(chatKey: string): number | null {
  const relay = keptProviderRelay(chatKey)
  return relay && keptProviderRelayOutstanding(relay.info) ? relay.info.pid : null
}

/** Chats whose agent this app reattached from the last run; it stays true after that agent ends. */
const reattachedFromLastRun = new Set<string>()

export function noteProviderRelayReattachedFromLastRun(chatKey: string): void {
  reattachedFromLastRun.add(chatKey)
}

/** A deleted chat leaves no history here: what this run learned about it goes with it. */
export function forgetProviderRelayChatHistory(chatKey: string): void {
  reattachedFromLastRun.delete(chatKey)
  idleStoppedThisRun.delete(chatKey)
}

/**
 * The last run's writer for this chat was kept, not stopped by its quit: still held by the daemon,
 * or reattached by this app (even if a Stop has ended it since), or its daemon start can't say yet.
 * Its turns ended here, never by quit.
 */
export function providerRelayKeptFromLastRun(chatKey: string): boolean {
  return (
    reattachedFromLastRun.has(chatKey) ||
    providerRelayRunUnknown(chatKey) ||
    keptRunningProviderRelayPid(chatKey) !== null
  )
}
