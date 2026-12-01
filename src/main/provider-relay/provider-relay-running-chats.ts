import type { ProviderRelayInfo } from '../daemon/protocol/daemon-provider-relay-protocol'
import { MAX_LISTED_CHAT_KEYS } from '../daemon/provider-relay/provider-relay-chat-index'
import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import { isNewerDaemonRelayClient } from '../daemon/providers/routing/daemon-newer-protocol-relay-clients'
import { providerRelayChannel } from './provider-relay-channel'
import { connectedRelayClient } from './provider-relay-connected-client'
import { providerRelayRoute } from './provider-relay-route'

/** A chat asked about, by its agent's relay when that is known: a daemon answers for one relay
 *  without walking the chat's others. */
export type RunningChatAsk = { chatKey: string; relayId?: string }

/** One daemon's rows that answer `asks`, asked by relay ids, then by chat keys, in lists of at most
 *  MAX_LISTED_CHAT_KEYS; [] for a daemon without relays, null when it didn't answer. */
async function listChatRelays(
  client: DaemonClient,
  asks: readonly RunningChatAsk[]
): Promise<ProviderRelayInfo[] | null> {
  // A newer Orca's daemon is connected only by a chat whose run names it; one this app never
  // connected stays unknown, so a lookup never holds it open past its idle exit.
  if (isNewerDaemonRelayClient(client) && !client.isConnected()) {
    return null
  }
  // A daemon that dropped and came back is asked again, not taken as unknown forever.
  await connectedRelayClient(client)
  const identity = client.getDaemonIdentity()
  // A daemon without relays runs none; a disconnected one's are unknown.
  if (!identity?.providerRelay) {
    return identity === null ? null : []
  }
  const channel = providerRelayChannel(client)
  const byRelay = new Map(asks.flatMap((ask) => (ask.relayId ? [[ask.relayId, ask.chatKey]] : [])))
  const unnamed = new Set(asks.flatMap((ask) => (ask.relayId ? [] : [ask.chatKey])))
  const chatKeys = [...unnamed]
  const found: ProviderRelayInfo[] = []
  // Every relay, from a daemon that honors no filter: that one answer covers every ask.
  const complete = (relays: readonly ProviderRelayInfo[]): ProviderRelayInfo[] =>
    relays.filter((info) =>
      byRelay.has(info.relayId)
        ? byRelay.get(info.relayId) === info.chatKey
        : unnamed.has(info.chatKey)
    )
  const relayIds = [...byRelay.keys()]
  for (let at = 0; at < relayIds.length; at += MAX_LISTED_CHAT_KEYS) {
    const batch = new Set(relayIds.slice(at, at + MAX_LISTED_CHAT_KEYS))
    const listed = await channel.list(undefined, [...batch]).catch(() => null)
    if (!listed) {
      return null
    }
    // A row it wasn't asked for: the daemon listed every relay.
    if (listed.relays.some((info) => !batch.has(info.relayId))) {
      return complete(listed.relays)
    }
    found.push(...listed.relays.filter((info) => byRelay.get(info.relayId) === info.chatKey))
  }
  for (let at = 0; at < chatKeys.length; at += MAX_LISTED_CHAT_KEYS) {
    const batch = chatKeys.slice(at, at + MAX_LISTED_CHAT_KEYS)
    const listed = await channel.listChats(batch).catch(() => null)
    if (!listed) {
      return null
    }
    if (listed.listsChats !== true) {
      return complete(listed.relays)
    }
    const wanted = new Set(batch)
    found.push(...listed.relays.filter((info) => wanted.has(info.chatKey)))
  }
  return found
}

/**
 * The relays a terminal host runs now for each asked chat (only the asked relay, when one is
 * named), by every daemon's own list, asked about those chats alone. Empty where nothing can be
 * kept (Windows); null when a daemon didn't answer or this app holds no daemon of its own (an
 * earlier one it never reached may still run agents).
 */
export async function providerRelayRunningRelays(
  asks: readonly RunningChatAsk[],
  options: { requireAllDaemons?: boolean } = {}
): Promise<ReadonlyMap<string, readonly string[]> | null> {
  const requireAllDaemons = options.requireAllDaemons !== false
  const route = providerRelayRoute()
  if (!route) {
    // Why: `orca serve` installs no route but shares the desktop app's data, whose daemon may
    // still run kept agents; only Windows keeps none.
    return process.platform === 'win32' ? new Map() : null
  }
  if (asks.length === 0) {
    return new Map()
  }
  const [current, clients] = await Promise.all([
    route.current().catch(() => null),
    route.all().catch(() => null)
  ])
  if (!current || !clients) {
    return null
  }
  const targets = clients.includes(current) ? clients : [current, ...clients]
  // One daemon at a time, so a round never has more than one list in flight.
  const running = new Map<string, string[]>()
  for (const client of targets) {
    if (!requireAllDaemons && client !== current && !client.isConnected()) {
      continue
    }
    const listed = await listChatRelays(client, asks)
    if (!listed) {
      if (requireAllDaemons || client === current) {
        return null
      }
      continue
    }
    for (const info of listed) {
      if (info.exit === null) {
        const relays = running.get(info.chatKey) ?? []
        relays.push(info.relayId)
        running.set(info.chatKey, relays)
      }
    }
  }
  return running
}

/** Which asked chats a terminal host runs an agent for now; see providerRelayRunningRelays. */
export async function providerRelayRunningChats(
  asks: readonly RunningChatAsk[]
): Promise<ReadonlySet<string> | null> {
  const running = await providerRelayRunningRelays(asks)
  return running && new Set(running.keys())
}
