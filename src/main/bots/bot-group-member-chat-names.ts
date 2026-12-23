// A member's chat lives in its bot's home, so the bot's chat list, its row line, its items' Chat
// field and "Replying in" all name it by its record: the room's name, not the room's prompt.
import { botGroupRoom, type BotGroup } from '../../shared/bots/bot-group'
import { normalizeAgentSessionConversationName } from '../../shared/agent-session/conversation-naming/agent-session-conversation-name'
import { requireStructuredHost } from './bot-chat-session'
import type { BotGroupRuntime } from './bot-group-runtime'

const pendingNames = new WeakMap<BotGroupRuntime, Map<string, number>>()

/** A room's name as people see it: a thread's title, else the group's name. */
export function botGroupRoomTitle(group: BotGroup, threadId: string | undefined): string {
  const thread = threadId ? group.threads?.find((entry) => entry.id === threadId) : undefined
  return thread?.title ?? group.name
}

/** Names every member chat of `groups` (all rooms when omitted) after its room as saved when each
 *  name is written, so an older pass never writes over a newer one. The room owns its member chats'
 *  names: a room save sets them, over any rename. `kept` is for the one pass on load that names
 *  chats made before this rule: it leaves a chat already given a name by hand alone. Naming is
 *  metadata: a chat that cannot be renamed blocks nothing. */
export async function nameBotGroupMemberChats(
  botGroups: BotGroupRuntime,
  groups: readonly BotGroup[] = botGroups.store.list(),
  { kept = false, isCurrent }: { kept?: boolean; isCurrent?: () => boolean } = {}
): Promise<void> {
  // No rooms, nothing to name: the chat host is not opened for it.
  if (groups.length === 0) {
    return
  }
  const host = await requireStructuredHost(
    botGroups.runtime,
    isCurrent ? { refuseDuringShutdown: true } : undefined
  )
  if (host.deps.store.readOnly) {
    return
  }
  const sessions = groups.flatMap((group) =>
    [undefined, ...(group.threads ?? []).map((thread) => thread.id)].flatMap((threadId) =>
      botGroupRoom(group, threadId).members.map((member) => member.sessionId)
    )
  )
  const pending = pendingNames.get(botGroups) ?? new Map<string, number>()
  pendingNames.set(botGroups, pending)
  for (const sessionId of sessions) {
    if (isCurrent && !isCurrent()) {
      return
    }
    const record = host.deps.store.getConversation(sessionId)
    const named = record?.conversationNameSource === 'user'
    if (!record || (kept && named)) {
      continue
    }
    // The room as saved now, not as this pass was handed it: a later save's pass may have run.
    const found = botGroups.store.memberOf(sessionId)
    const title = found ? botGroupRoomTitle(found.group, found.threadId) : null
    const name = title ? normalizeAgentSessionConversationName(title) : null
    // An equal published name may still have a different name write queued behind it.
    if (!title || !name || (named && record.conversationName === name && !pending.has(sessionId))) {
      continue
    }
    pending.set(sessionId, (pending.get(sessionId) ?? 0) + 1)
    try {
      await host
        .setUserConversationName(sessionId, title, 'rename')
        .catch((error: unknown) => console.warn('[bot-groups] naming a member chat failed', error))
    } finally {
      const remaining = (pending.get(sessionId) ?? 1) - 1
      if (remaining === 0) {
        pending.delete(sessionId)
      } else {
        pending.set(sessionId, remaining)
      }
    }
  }
}
