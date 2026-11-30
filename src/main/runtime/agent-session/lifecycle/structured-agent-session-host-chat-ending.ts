import type { OrcadEndHostChatsResult } from '../../../../shared/remote-runtime/orcad-lifecycle/orcad-end-host-chats-contract'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { providerRelayChannel } from '../../../provider-relay/provider-relay-channel'
import { providerRelayRoute } from '../../../provider-relay/provider-relay-route'

/**
 * Ends every chat this host runs, as removing the host ends its terminals: each open conversation
 * (bots' too) is closed, then every agent its terminal daemon still keeps (detached, ended with
 * unread output, or an idle shared server), so the daemon holds no chat. The host stays up.
 */
export async function endStructuredAgentSessionHostChats(): Promise<OrcadEndHostChatsResult> {
  const host = getStructuredAgentSessionHost()
  const chats = host?.loadedSessionIds() ?? []
  if (host) {
    await Promise.allSettled(chats.map((sessionId) => host.close(sessionId, 'user-close')))
  }
  const clients =
    (await providerRelayRoute()
      ?.all()
      .catch(() => null)) ?? []
  let relays = 0
  await Promise.allSettled(
    clients.map(async (client) => {
      const channel = providerRelayChannel(client)
      const listed = await channel.list().catch(() => null)
      relays += listed?.relays.length ?? 0
      await Promise.allSettled(listed?.relays.map((relay) => channel.close(relay.relayId)) ?? [])
    })
  )
  return { chats: chats.length, relays }
}
