import { providerRelayChannel } from './provider-relay-channel'
import { providerRelayRoute } from './provider-relay-route'

/**
 * Chats whose agent a terminal host runs now, by every daemon's own list; empty where nothing can
 * be kept (no relay route), null when a daemon didn't answer.
 */
export async function providerRelayRunningChats(): Promise<ReadonlySet<string> | null> {
  const route = providerRelayRoute()
  if (!route) {
    return new Set()
  }
  const clients = await route.all().catch(() => null)
  if (!clients) {
    return null
  }
  const lists = await Promise.all(
    clients.map(async (client) => {
      const identity = client.getDaemonIdentity()
      // A daemon without relays runs none; a disconnected one's are unknown.
      if (!identity?.providerRelay) {
        return identity === null ? null : { relays: [] }
      }
      return providerRelayChannel(client)
        .list()
        .catch(() => null)
    })
  )
  if (lists.includes(null)) {
    return null
  }
  return new Set(
    lists.flatMap((listed) =>
      (listed?.relays ?? []).flatMap((info) => (info.exit === null ? [info.chatKey] : []))
    )
  )
}
