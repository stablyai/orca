import { isNewerDaemonRelayClient } from '../daemon/providers/routing/daemon-newer-protocol-relay-clients'
import { dropListedProviderRelay } from './provider-relay-chat-drop'
import { keptProviderRelayUnread } from './provider-relay-launch-inventory'
import { listProviderRelaysAnswering } from './provider-relay-running-chats'

/**
 * Ends the agents of `agent` no app has attached (a chat not reopened since a restart), for a
 * setting they launched with that no longer holds: their chats start afresh at their next send.
 * One holding output no app has read yet goes on until its chat takes it, then owes a fresh agent
 * at its next send (its launch note no longer matches). A newer Orca's daemon keeps its own.
 * Rejects when a close failed; on a daemon that doesn't answer, that fresh-agent check is all.
 */
export async function endDetachedProviderRelays(agent: string): Promise<void> {
  const listed = await listProviderRelaysAnswering()
  if (!listed?.complete) {
    console.warn('[provider-relay] a daemon did not list its agents; its kept ones go on')
  }
  const relays = listed?.relays ?? []
  const closes = await Promise.allSettled(
    relays
      .filter(
        ({ channel, info }) =>
          info.agent === agent &&
          !info.attached &&
          info.exit === null &&
          !keptProviderRelayUnread(info) &&
          !isNewerDaemonRelayClient(channel.client)
      )
      .map(({ channel, info }) => {
        dropListedProviderRelay(info.chatKey)
        return channel.close(info.relayId)
      })
  )
  if (closes.some((close) => close.status === 'rejected')) {
    throw new Error('A kept chat agent on the terminal host could not be stopped. Try again.')
  }
}
