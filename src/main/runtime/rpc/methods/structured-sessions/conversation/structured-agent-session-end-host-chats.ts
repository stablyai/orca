import { defineMethod } from '../../../core'
import {
  ORCAD_END_HOST_CHATS_METHOD,
  type OrcadEndHostChatsResult
} from '../../../../../../shared/remote-runtime/orcad-lifecycle/orcad-end-host-chats-contract'
import { getStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { providerRelayRoute } from '../../../../../provider-relay/provider-relay-route'
import { providerRelayChannel } from '../../../../../provider-relay/provider-relay-channel'

/**
 * Removing a host ends its chats as it ends its terminals: every open conversation (bots' too) is
 * closed, then every agent its terminal daemon still keeps (detached, ended with unread output, or
 * an idle shared server) is closed so the host's census can reach zero. The host itself stays up.
 */
export const STRUCTURED_AGENT_SESSION_END_HOST_CHATS_METHOD = defineMethod({
  name: ORCAD_END_HOST_CHATS_METHOD,
  permission: 'workspace',
  params: null,
  handler: async (): Promise<OrcadEndHostChatsResult> => {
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
})
