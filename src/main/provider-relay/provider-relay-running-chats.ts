import type { ProviderRelayInfo } from '../daemon/protocol/daemon-provider-relay-protocol'
import { providerRelayChannel, type ProviderRelayChannel } from './provider-relay-channel'
import { listProviderRelayInstance } from './provider-relay-launch-inventory'
import { connectedRelayClient } from './provider-relay-connected-client'
import { providerRelayRoute } from './provider-relay-route'

type ListedRelay = { channel: ProviderRelayChannel; info: ProviderRelayInfo }

/** Every relay every daemon lists: empty where nothing can be kept (Windows), null when a daemon
 *  didn't answer or this app holds no daemon of its own (an earlier one it never reached may still
 *  run agents). */
async function listEveryProviderRelay(): Promise<ListedRelay[] | null> {
  const route = providerRelayRoute()
  if (!route) {
    // Why: `orca serve` installs no route but shares the desktop app's data, whose daemon may
    // still run kept agents; only Windows keeps none.
    return process.platform === 'win32' ? [] : null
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
      // A daemon that dropped and came back is asked again, not taken as unknown forever.
      await connectedRelayClient(client)
      const identity = client.getDaemonIdentity()
      // A daemon without relays runs none; a disconnected one's are unknown.
      if (!identity?.providerRelay) {
        return identity === null ? null : []
      }
      const channel = providerRelayChannel(client)
      // Shares the launch inventory's listing (one in flight, or one under 2 s old) and only reads.
      const listed = await listProviderRelayInstance(client, identity.launchNonce, false, true)
      return listed && [...listed.values()].map((info) => ({ channel, info }))
    })
  )
  return lists.some((listed) => listed === null) ? null : lists.flatMap((listed) => listed ?? [])
}

/** Chats whose agent a terminal host runs now, by every daemon's own list (see above for null). */
export async function providerRelayRunningChats(): Promise<ReadonlySet<string> | null> {
  const relays = await listEveryProviderRelay()
  return relays && new Set(relays.flatMap(({ info }) => (info.exit === null ? [info.chatKey] : [])))
}
