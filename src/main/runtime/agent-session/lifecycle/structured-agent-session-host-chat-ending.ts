import type { OrcadEndHostChatsResult } from '../../../../shared/remote-runtime/orcad-lifecycle/orcad-end-host-chats-contract'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { providerRelayChannel } from '../../../provider-relay/provider-relay-channel'
import { providerRelayRoute } from '../../../provider-relay/provider-relay-route'
import { keptProviderRelayUnread } from '../../../provider-relay/provider-relay-launch-listing'
import type { ProviderRelayInfo } from '../../../daemon/protocol/daemon-provider-relay-protocol'
import { mapWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'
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
 * unread output, or an idle shared server). Chats still reattaching at startup finish first, and a
 * kept chat whose output no app took yet is reattached before it closes, so what its agent printed
 * reaches the chat; output nothing could replay stays with the daemon. The host stays up.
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
  const listAll = async () =>
    Promise.all(
      clients.map(async (client) => {
        const channel = providerRelayChannel(client)
        return { channel, relays: (await channel.list().catch(() => null))?.relays ?? [] }
      })
    )
  const undrained = (relay: ProviderRelayInfo): boolean =>
    !relay.attached && keptProviderRelayUnread(relay)
  // A kept chat whose output no app took yet is reattached first, which replays that output into
  // the chat, then closed through its own agent's stop.
  const pending = (await listAll()).flatMap(({ relays }) =>
    relays.filter(
      (relay) =>
        undrained(relay) && Boolean(relay.chatKey && host?.deps.store.getRecord(relay.chatKey))
    )
  )
  if (host) {
    await mapWithConcurrency(pending, 4, async ({ chatKey }) => {
      await host.mutations.rebindKeptAgent(chatKey).catch(() => 'unresolved')
      await host.close(chatKey, 'user-close').catch(() => {})
    })
  }
  // Every other agent's record goes; one still holding output nothing could replay stays with
  // the daemon (its census still counts what it keeps), never deleted unread.
  let relays = 0
  await Promise.allSettled(
    (await listAll()).flatMap(({ channel, relays: listed }) => {
      relays += listed.length
      return listed
        .filter((relay) => !undrained(relay))
        .map((relay) => channel.close(relay.relayId))
    })
  )
  return { chats: chats.length, relays }
}
