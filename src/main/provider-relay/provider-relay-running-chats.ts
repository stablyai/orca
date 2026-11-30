import type { ProviderRelayInfo } from '../daemon/protocol/daemon-provider-relay-protocol'
import { providerRelayChannel, type ProviderRelayChannel } from './provider-relay-channel'
import { providerRelayRoute } from './provider-relay-route'

type ListedRelay = { channel: ProviderRelayChannel; info: ProviderRelayInfo }

/** Every relay every daemon lists: empty where nothing can be kept (no relay route), null when a
 *  daemon didn't answer or this app holds no daemon of its own (an earlier one it never reached
 *  may still run agents). */
export async function listEveryProviderRelay(): Promise<ListedRelay[] | null> {
  const listed = await listProviderRelaysAnswering()
  return listed && (listed.complete ? listed.relays : null)
}

/** The relays of every daemon that answered; `complete` as for `listEveryProviderRelay`. */
export async function listProviderRelaysAnswering(): Promise<{
  relays: ListedRelay[]
  complete: boolean
} | null> {
  const route = providerRelayRoute()
  if (!route) {
    return { relays: [], complete: true }
  }
  const [current, clients] = await Promise.all([
    route.current().catch(() => null),
    route.all().catch(() => null)
  ])
  if (!clients) {
    return null
  }
  const lists = await Promise.all(
    clients.map(async (client) => {
      const identity = client.getDaemonIdentity()
      // A daemon without relays runs none; a disconnected one's are unknown.
      if (!identity?.providerRelay) {
        return identity === null ? null : []
      }
      const channel = providerRelayChannel(client)
      return channel.list().then(
        (listed) => listed.relays.map((info) => ({ channel, info })),
        () => null
      )
    })
  )
  return {
    relays: lists.flatMap((listed) => listed ?? []),
    complete: current !== null && lists.every((listed) => listed !== null)
  }
}

/** Chats whose agent a terminal host runs now, by every daemon's own list (see above for null). */
export async function providerRelayRunningChats(): Promise<ReadonlySet<string> | null> {
  const relays = await listEveryProviderRelay()
  return relays && new Set(relays.flatMap(({ info }) => (info.exit === null ? [info.chatKey] : [])))
}
