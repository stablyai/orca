import type { OrcadEndHostChatsResult } from '../../../../shared/remote-runtime/orcad-lifecycle/orcad-end-host-chats-contract'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { providerRelayChannel } from '../../../provider-relay/provider-relay-channel'
import { providerRelayRoute } from '../../../provider-relay/provider-relay-route'
import { keptProviderRelayUnread } from '../../../provider-relay/provider-relay-launch-listing'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'

/** A start's reattach of its kept chats replays their unread output; ending waits this long for it. */
const REATTACH_WAIT_MS = 20_000
let reattached: () => Promise<unknown> = async () => {}

/** The host's runtime: settles once its launch reattached (or gave up on) the chats it kept. */
export function setStructuredAgentSessionHostReattached(wait: () => Promise<unknown>): void {
  reattached = wait
}

/**
 * Ends every chat this host runs, as removing the host ends its terminals: each open conversation
 * (bots' too) is closed, then every agent its terminal daemon still keeps (detached, ended with
 * unread output, or an idle shared server). Chats still reattaching at startup finish first, so
 * what their agents printed meanwhile reaches the chat; an agent whose output no app took yet is
 * stopped instead, and the daemon keeps that output for its chat to replay. The host stays up.
 */
export async function endStructuredAgentSessionHostChats(): Promise<OrcadEndHostChatsResult> {
  // Kept chats still reattaching would lose output their agents printed while no app was there.
  await withTimeout(
    reattached().catch(() => {}),
    REATTACH_WAIT_MS,
    undefined
  )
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
      await Promise.allSettled(
        (listed?.relays ?? []).map(async (relay) => {
          // Output no app took yet stays with the daemon, which keeps an ended agent's output for
          // its chat to replay later; a running one is only stopped so its work ends.
          if (!relay.attached && keptProviderRelayUnread(relay)) {
            if (relay.exit === null && relay.pid > 0) {
              process.kill(relay.pid, 'SIGTERM')
            }
            return
          }
          await channel.close(relay.relayId)
        })
      )
    })
  )
  return { chats: chats.length, relays }
}
