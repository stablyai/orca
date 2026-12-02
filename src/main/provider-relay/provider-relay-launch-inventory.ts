import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import type { ProviderRelayInfo } from '../daemon/protocol/daemon-provider-relay-protocol'
import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import type { ProviderRelayChannel } from './provider-relay-channel'
import { isNewerDaemonRelayClient } from '../daemon/providers/routing/daemon-newer-protocol-relay-clients'
import { serveKeptToolGrants } from '../bots/tool-relay/kept-tool-grants'
import { sharedProviderRelaySpawnTokenRead } from './provider-relay-spawn-token'
import { scheduleProviderRelayRelist } from './provider-relay-relist'
import { keepListedProviderRelays } from './provider-relay-unsupported-cleanup'
import type { TargetedRelayLookupResult } from './provider-relay-targeted-lookup'
import {
  activeInstanceCleanup,
  listProviderRelayInstanceWith,
  listProviderRelayOneWith,
  prefetchProviderRelayInstanceBatchWith,
  providerRelayListedIdleStopped
} from './provider-relay-instance-listings'
export { activeInstanceCleanup, providerRelayListedIdleStopped }
import {
  providerRelayRunAskUnfenced,
  providerRelayRunUnknown,
  providerRelayRunUnreachableExhausted
} from './provider-relay-run-verdicts'
export {
  beginProviderRelayRunAsk,
  forgetIdleProviderRelayRunVerdict,
  forgetProviderRelayRunVerdict,
  noteProviderRelayRunUnreachableExhausted,
  noteProviderRelayRunVerdict,
  providerRelayRunAskAwaitsProof,
  providerRelayRunAskCurrent,
  providerRelayRunUnknown,
  providerRelayRunUnreachableExhausted
} from './provider-relay-run-verdicts'
import {
  providerRelayAgentShared,
  registerSharedProviderRelayAgent,
  type SharedProviderRelayAgent
} from './provider-relay-shared-agents'

const DAEMON_WAIT_MS = 10_000
const RETRY_AFTER_MS = 30_000

export type KeptProviderRelay = { channel: ProviderRelayChannel; info: ProviderRelayInfo }

const listed = new Map<string, KeptProviderRelay>()
let listing: Promise<void> | null = null
let firstListing: Promise<void> | null = null
let launchListed = false
let retryAt = 0

const idleStoppedThisRun = new Set<string>()
const spawnTokens = new Map<string, string>()
const reattachableAgents = new Set<string>()
const opensEndedAgents = new Set<string>()
const keepableProviders = new Set<string>()
const reattachedFromLastRun = new Set<string>()

export function registerReattachableProviderRelayAgent(
  agent: string,
  options: { opensEnded?: boolean; provider?: string; shared?: SharedProviderRelayAgent } = {}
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

export const keptProviderRelayUnread = (info: ProviderRelayInfo): boolean =>
  info.nextSeq - 1 > info.ackedSeq

export const providerRelayAgentReattachable = (agent: string): boolean =>
  reattachableAgents.has(agent)

export const providerRelayAgentOpensEnded = (agent: string | null): boolean =>
  agent !== null && opensEndedAgents.has(agent)

export function keptProviderRelayOutstanding(info: ProviderRelayInfo): boolean {
  return (
    info.exit === null ||
    (providerRelayAgentOpensEnded(info.agent) && keptProviderRelayUnread(info))
  )
}

export function keptProviderRelayAttachable(
  info: ProviderRelayInfo
): info is ProviderRelayInfo & { pid: number } {
  return info.pid !== null && keptProviderRelayOutstanding(info)
}

const keep = (
  channel: ProviderRelayChannel,
  instance: string,
  relays: readonly ProviderRelayInfo[]
) => keepListedProviderRelays(channel, instance, relays, reattachableAgents, idleStoppedThisRun)

export async function placeKeptProviderRelay(
  chatKey: string,
  relay: KeptProviderRelay,
  ask: number
) {
  const placed = () => listed.get(chatKey)?.info.relayId === relay.info.relayId
  if (!providerRelayRunAskUnfenced(chatKey, ask) || placed()) {
    return
  }
  const token = providerRelayAgentShared(relay.info.agent)
    ? null
    : await sharedProviderRelaySpawnTokenRead(chatKey, relay.info)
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

export const keptProviderRelaySpawnToken = (chatKey: string): string | null =>
  listed.has(chatKey) ? (spawnTokens.get(chatKey) ?? null) : null

export function listProviderRelayInstance(
  client: DaemonClient,
  instance: string,
  fresh = false,
  observe = false
): Promise<ReadonlyMap<string, ProviderRelayInfo> | null> {
  return listProviderRelayInstanceWith(client, instance, fresh, observe, keep)
}

export function prefetchProviderRelayInstanceBatch(
  client: DaemonClient,
  instance: string,
  relayIds: readonly string[],
  observe = false
): Promise<void> {
  return prefetchProviderRelayInstanceBatchWith(client, instance, relayIds, observe, keep)
}

export function listProviderRelayOne(
  client: DaemonClient,
  instance: string,
  relayId: string,
  fresh = false,
  observe = false
): Promise<TargetedRelayLookupResult> {
  return listProviderRelayOneWith(client, instance, relayId, fresh, observe, keep)
}

async function listOne(client: DaemonClient): Promise<boolean> {
  if (isNewerDaemonRelayClient(client) && !client.isConnected()) {
    return true
  }
  const identity = client.getDaemonIdentity()
  if (!identity?.providerRelay) {
    return identity !== null
  }
  const listedRelays = await listProviderRelayInstance(client, identity.launchNonce)
  serveKeptToolGrants(listedRelays?.values() ?? [])
  return listedRelays !== null
}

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

export const providerRelayMayKeep = (provider: string, ownerOnLocalHost: boolean): boolean =>
  ownerOnLocalHost && process.platform !== 'win32' && keepableProviders.has(provider)

export const providerRelayChatsIdleStoppedThisRun = (): ReadonlySet<string> => idleStoppedThisRun

export const keptProviderRelay = (chatKey: string): KeptProviderRelay | undefined =>
  listed.get(chatKey)

export const rememberKeptProviderRelay = (chatKey: string, relay: KeptProviderRelay): void => {
  listed.set(chatKey, relay)
}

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

export function keptRunningProviderRelayPid(chatKey: string): number | null {
  const relay = keptProviderRelay(chatKey)
  return relay && keptProviderRelayOutstanding(relay.info) ? relay.info.pid : null
}

export function noteProviderRelayReattachedFromLastRun(chatKey: string): void {
  reattachedFromLastRun.add(chatKey)
}

export function providerRelayKeptFromLastRun(chatKey: string): boolean {
  return (
    reattachedFromLastRun.has(chatKey) ||
    (providerRelayRunUnknown(chatKey) && !providerRelayRunUnreachableExhausted(chatKey)) ||
    keptRunningProviderRelayPid(chatKey) !== null
  )
}
