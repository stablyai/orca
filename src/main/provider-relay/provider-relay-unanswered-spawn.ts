import type { ProviderRelayChannel } from './provider-relay-channel'
import { KeptProviderRelayUnreachableError } from './provider-relay-kept-rebind'

type Spawned = Awaited<ReturnType<ProviderRelayChannel['spawn']>>

/** Chats whose spawn went unanswered and whose daemon couldn't say since whether it started one. */
const unresolved = new Set<string>()

/**
 * An unanswered spawn may still have started the agent, and nothing else may start beside it: the
 * daemon's own list says. One it lists for the chat is taken as this spawn's; none means none runs;
 * no answer refuses the start, so the chat's next send asks again.
 */
export async function unansweredSpawn(
  channel: ProviderRelayChannel,
  chatKey: string
): Promise<Spawned> {
  const listed = await channel.list().catch(() => null)
  if (!listed) {
    unresolved.add(chatKey)
    throw new KeptProviderRelayUnreachableError(chatKey)
  }
  unresolved.delete(chatKey)
  const started = listed.relays.find(
    (info) => info.chatKey === chatKey && !info.attached && info.exit === null && info.pid !== null
  )
  const pid = started?.pid ?? null
  return started && pid !== null
    ? {
        relayId: started.relayId,
        pid,
        ...(listed.daemonInstance ? { daemonInstance: listed.daemonInstance } : {})
      }
    : { refused: 'unavailable' }
}

/** Before anything starts for a chat whose spawn went unanswered: the agent the daemon lists for
 *  it is that spawn's; none lets the start go on; no daemon to ask refuses it again. */
export async function settleUnansweredSpawn(
  channel: ProviderRelayChannel | null,
  chatKey: string
): Promise<Extract<Spawned, { relayId: string }> | null> {
  if (!unresolved.has(chatKey)) {
    return null
  }
  if (!channel) {
    throw new KeptProviderRelayUnreachableError(chatKey)
  }
  const found = await unansweredSpawn(channel, chatKey)
  return 'relayId' in found ? found : null
}

/** The earlier unanswered spawn's agent, else a new spawn, settled from the list if unanswered. */
export async function spawnUnlessEarlier(
  channel: ProviderRelayChannel,
  chatKey: string,
  earlier: Spawned | null,
  spawn: () => Promise<Spawned>
): Promise<Spawned> {
  if (earlier) {
    return earlier
  }
  try {
    return await spawn()
  } catch {
    return unansweredSpawn(channel, chatKey)
  }
}
