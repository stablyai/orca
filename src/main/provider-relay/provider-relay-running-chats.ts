import type { ProviderRelayInfo } from '../daemon/protocol/daemon-provider-relay-protocol'
import { MAX_LISTED_CHAT_KEYS } from '../daemon/provider-relay/provider-relay-chat-index'
import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import { isNewerDaemonRelayClient } from '../daemon/providers/routing/daemon-newer-protocol-relay-clients'
import { providerRelayChannel } from './provider-relay-channel'
import { connectedRelayClient } from './provider-relay-connected-client'
import { providerRelayRoute } from './provider-relay-route'

/** One daemon's relays of `chatKeys`, asked for in lists of at most MAX_LISTED_CHAT_KEYS chats;
 *  [] for a daemon without relays, null when it didn't answer. */
async function listChatRelays(
  client: DaemonClient,
  chatKeys: readonly string[]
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
  const found: ProviderRelayInfo[] = []
  for (let at = 0; at < chatKeys.length; at += MAX_LISTED_CHAT_KEYS) {
    const batch = chatKeys.slice(at, at + MAX_LISTED_CHAT_KEYS)
    const listed = await channel.listChats(batch).catch(() => null)
    if (!listed) {
      return null
    }
    // A daemon from before the filter lists every relay: that one answer covers every chat asked.
    const complete = listed.listsChats !== true
    const wanted = new Set(complete ? chatKeys : batch)
    found.push(...listed.relays.filter((info) => wanted.has(info.chatKey)))
    if (complete) {
      break
    }
  }
  return found
}

/**
 * Which of `chatKeys` a terminal host runs an agent for now, by every daemon's own list, asked
 * about those chats alone. Empty where nothing can be kept (Windows); null when a daemon didn't
 * answer or this app holds no daemon of its own (an earlier one it never reached may still run
 * agents).
 */
export async function providerRelayRunningChats(
  chatKeys: readonly string[]
): Promise<ReadonlySet<string> | null> {
  const route = providerRelayRoute()
  if (!route) {
    // Why: `orca serve` installs no route but shares the desktop app's data, whose daemon may
    // still run kept agents; only Windows keeps none.
    return process.platform === 'win32' ? new Set() : null
  }
  if (chatKeys.length === 0) {
    return new Set()
  }
  const [current, clients] = await Promise.all([
    route.current().catch(() => null),
    route.all().catch(() => null)
  ])
  if (!current || !clients) {
    return null
  }
  // One daemon at a time, so a round never has more than one list in flight.
  const lists: ProviderRelayInfo[][] = []
  for (const client of clients) {
    const listed = await listChatRelays(client, chatKeys)
    if (!listed) {
      return null
    }
    lists.push(listed)
  }
  return new Set(
    lists.flatMap((listed) => listed.flatMap((info) => (info.exit === null ? [info.chatKey] : [])))
  )
}
