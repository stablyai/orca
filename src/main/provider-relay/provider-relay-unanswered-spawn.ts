import type { ProviderRelayChannel } from './provider-relay-channel'
import { KeptProviderRelayUnreachableError } from './provider-relay-kept-rebind'

/**
 * An unanswered spawn may still have started the agent, and nothing else may start beside it: the
 * daemon's own list says. One it lists for the chat is taken as this spawn's; none means none runs;
 * no answer refuses the start, so the chat's next send asks again.
 */
export async function unansweredSpawn(
  channel: ProviderRelayChannel,
  chatKey: string
): Promise<Awaited<ReturnType<ProviderRelayChannel['spawn']>>> {
  const listed = await channel.list().catch(() => null)
  if (!listed) {
    throw new KeptProviderRelayUnreachableError(chatKey)
  }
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
