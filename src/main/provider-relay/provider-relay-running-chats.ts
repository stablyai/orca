import { providerRelayChannel } from './provider-relay-channel'
import { providerRelayRoute } from './provider-relay-route'

/**
 * Chats whose agent a terminal host runs now, by every daemon's own list; empty where nothing can
 * be kept (no relay route), null when a daemon didn't answer or this app holds no daemon of its own
 * (an earlier one it never reached may still run agents).
 */
export async function providerRelayRunningChats(): Promise<ReadonlySet<string> | null> {
  const route = providerRelayRoute()
  if (!route) {
    return new Set()
  }
  const [current, clients] = await Promise.all([
    route.current().catch(() => null),
    route.all().catch(() => null)
  ])
  if (!current || !clients) {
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
