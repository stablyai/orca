import type { BotGroup, BotGroupMessage } from '../../shared/bots/bot-group'
import { BOT_GROUP_THREAD_TITLE_MAX_LENGTH } from '../../shared/bots/bot-group-schema'
import { botGroupMessageSummary } from './bot-group-attachments'
import type { BotGroupRuntime } from './bot-group-runtime'

// What an owner's post changes in its room's record. No roster change, so the revision stays and
// posts composed before it still send.

/** A thread is named by its first post, cut to one line, unless its owner named it first. */
export function titleThread(
  groups: BotGroupRuntime,
  threadId: string,
  message: BotGroupMessage
): void {
  const group = groups.store.get(message.groupId)
  if (group.threads?.find((thread) => thread.id === threadId)?.title) {
    return
  }
  const title = botGroupMessageSummary(message).slice(0, BOT_GROUP_THREAD_TITLE_MAX_LENGTH)
  const titled = {
    ...group,
    threads: group.threads?.map((thread) =>
      thread.id === threadId ? { ...thread, title } : thread
    )
  }
  groups.store.put(titled)
  groups.named(titled)
}

/** A post to one member here makes it the room's replier, so a follow-up without a mention
 *  reaches the same bot. "All bots" and "Only when mentioned" stay as the owner set them. */
export function followAddressedReplier(
  groups: BotGroupRuntime,
  room: BotGroup,
  audience: readonly string[]
): void {
  const [botId] = audience
  if (
    room.replyMode.kind !== 'bot' ||
    audience.length !== 1 ||
    botId === room.replyMode.botId ||
    !room.members.some((member) => member.botId === botId)
  ) {
    return
  }
  groups.store.put({ ...groups.store.get(room.id), replyMode: { kind: 'bot', botId } })
}
