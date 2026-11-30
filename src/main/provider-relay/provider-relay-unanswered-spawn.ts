import type { ProviderRelayChannel } from './provider-relay-channel'
import { KeptProviderRelayUnreachableError } from './provider-relay-kept-rebind'

type Spawned = Awaited<ReturnType<ProviderRelayChannel['spawn']>>

/** Past the daemon's own end for a never-attached agent (60 s), with room for its close. */
const UNANSWERED_SPAWN_ENDED_MS = 2 * 60_000

/** Chats whose spawn went unanswered and may still have an agent no app took, until when. */
const unresolved = new Map<string, number>()
/** Orphans whose close is under way. */
const closing = new Set<string>()

/**
 * An unanswered spawn may still have started the agent, and nothing may start beside it. The
 * daemon's own list says: an agent it lists for the chat that no app took is ended, never taken
 * (it may run on settings this launch no longer has), and the start is refused until the list
 * shows none; a daemon that can't answer refuses it too, until its own end for such an agent.
 * Why its own request: a shared listing can be one taken before the spawn.
 */
async function settle(channel: ProviderRelayChannel | null, chatKey: string): Promise<void> {
  const listed = channel
    ? await channel.list(undefined, { chatKeys: [chatKey] }).catch(() => null)
    : null
  const orphan = listed?.relays.find(
    (info) => info.chatKey === chatKey && !info.attached && info.exit === null
  )
  if (listed && !orphan) {
    unresolved.delete(chatKey)
    return
  }
  if (!unresolved.has(chatKey)) {
    unresolved.set(chatKey, Date.now() + UNANSWERED_SPAWN_ENDED_MS)
  }
  // One close per orphan at a time: a retry while it's slow sends no second one.
  if (orphan && channel && !closing.has(orphan.relayId)) {
    closing.add(orphan.relayId)
    void channel
      .close(orphan.relayId)
      .catch(() => {})
      .finally(() => closing.delete(orphan.relayId))
  }
  throw new KeptProviderRelayUnreachableError(chatKey)
}

/** Before anything starts for a chat whose spawn went unanswered: see `settle`. */
export async function settleUnansweredSpawn(
  channel: ProviderRelayChannel | null,
  chatKey: string
): Promise<void> {
  // Entries are in deadline order, so a launch reclaims only the expired ones at the front.
  const now = Date.now()
  for (const [chat, until] of unresolved) {
    if (now < until) {
      break
    }
    unresolved.delete(chat)
  }
  if (unresolved.has(chatKey)) {
    await settle(channel, chatKey)
  }
}

/** A spawn whose reply is lost is settled from the daemon's list before anything else starts. */
export async function spawnSettlingUnanswered(
  channel: ProviderRelayChannel,
  chatKey: string,
  spawn: () => Promise<Spawned>
): Promise<Spawned> {
  try {
    return await spawn()
  } catch {
    // Moved to the back, keeping the map in deadline order.
    unresolved.delete(chatKey)
    unresolved.set(chatKey, Date.now() + UNANSWERED_SPAWN_ENDED_MS)
    await settle(channel, chatKey)
    return { refused: 'unavailable' }
  }
}
