import { isNewerDaemonRelayClient } from '../daemon/providers/routing/daemon-newer-protocol-relay-clients'
import { dropListedProviderRelay } from './provider-relay-launch-inventory'
import { listEveryProviderRelay } from './provider-relay-running-chats'

/**
 * Ends the agents of `agent` no app has attached (a chat not reopened since a restart), for a
 * setting they launched with that no longer holds: their chats start afresh at their next send.
 * A newer Orca's daemon keeps its own.
 */
export async function endDetachedProviderRelays(agent: string): Promise<void> {
  const relays = (await listEveryProviderRelay()) ?? []
  await Promise.allSettled(
    relays
      .filter(
        ({ channel, info }) =>
          info.agent === agent &&
          !info.attached &&
          info.exit === null &&
          !isNewerDaemonRelayClient(channel.client)
      )
      .map(({ channel, info }) => {
        dropListedProviderRelay(info.chatKey)
        return channel.close(info.relayId)
      })
  )
}
