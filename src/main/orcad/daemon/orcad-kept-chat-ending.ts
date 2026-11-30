import { providerRelayRoute } from '../../provider-relay/provider-relay-route'
import { providerRelayChannel } from '../../provider-relay/provider-relay-channel'
import type { DaemonClient } from '../../daemon/transport/client/daemon-client'
import { withTimeout } from '../../../shared/concurrency/promise-timeout-fallback'

/** Inside the managed stop's budget; past it the retirement census decides as before. */
const ENDING_BUDGET_MS = 5_000
const LIST_TIMEOUT_MS = 2_000
const RELIST_MS = 250

/**
 * A stop that retires the daemon (remove, restart, rollback) ends the host's chats as it did before
 * they were kept: open chats close through the session runtime, and agents the daemon kept for chats
 * nobody reopened end here, so the daemon is idle and can retire.
 */
export function endOrcadKeptChats(): Promise<void> {
  return withTimeout(endChats(), ENDING_BUDGET_MS, undefined)
}

async function endChats(): Promise<void> {
  const deadline = Date.now() + ENDING_BUDGET_MS
  const { stopStructuredAgentSessionRuntime } =
    await import('../../runtime/agent-session/installation/structured-agent-session-runtime')
  await stopStructuredAgentSessionRuntime({ trigger: 'quit' })
  const clients =
    (await providerRelayRoute()
      ?.all()
      .catch(() => [])) ?? []
  await Promise.all(clients.map((client) => endListedRelays(client, deadline).catch(() => {})))
}

async function endListedRelays(client: DaemonClient, deadline: number): Promise<void> {
  const channel = providerRelayChannel(client)
  // Ended agents whose output nobody read count as live work too; closing one drops it and its
  // spool, as the chats' end did before they were kept.
  const listed = async () => (await channel.list(LIST_TIMEOUT_MS)).relays
  const relays = await listed()
  await Promise.all(relays.map((relay) => channel.close(relay.relayId).catch(() => {})))
  while (relays.length > 0 && Date.now() < deadline && (await listed()).length > 0) {
    await new Promise((resolve) => setTimeout(resolve, RELIST_MS))
  }
}
