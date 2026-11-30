import { providerRelayRoute } from '../../provider-relay/provider-relay-route'
import { providerRelayChannel } from '../../provider-relay/provider-relay-channel'
import type { DaemonClient } from '../../daemon/transport/client/daemon-client'

/** The daemon's close ladder is bounded; past this the retirement census decides as before. */
const ENDED_WAIT_MS = 10_000
const RELIST_MS = 250

/**
 * A stop that retires the daemon (remove, restart, rollback) ends the host's chats as it did before
 * they were kept: open chats close through the session runtime, and agents the daemon kept for chats
 * nobody reopened end here, so the daemon is idle and can retire.
 */
export async function endOrcadKeptChats(): Promise<void> {
  const { stopStructuredAgentSessionRuntime } =
    await import('../../runtime/agent-session/installation/structured-agent-session-runtime')
  await stopStructuredAgentSessionRuntime({ trigger: 'quit' })
  const clients =
    (await providerRelayRoute()
      ?.all()
      .catch(() => [])) ?? []
  await Promise.all(clients.map((client) => endListedRelays(client).catch(() => {})))
}

async function endListedRelays(client: DaemonClient): Promise<void> {
  const channel = providerRelayChannel(client)
  const live = async () => (await channel.list()).relays.filter((relay) => relay.exit === null)
  const relays = await live()
  await Promise.all(relays.map((relay) => channel.close(relay.relayId).catch(() => {})))
  const deadline = Date.now() + ENDED_WAIT_MS
  while (relays.length > 0 && Date.now() < deadline && (await live()).length > 0) {
    await new Promise((resolve) => setTimeout(resolve, RELIST_MS))
  }
}
