import type { z } from 'zod'
import {
  botGroupRoom,
  type BotGroup,
  type BotGroupMember,
  type BotGroupReplyMode,
  type BotGroupSetReplies
} from '../../shared/bots/bot-group'
import { BotFailureError } from '../../shared/bots/bot-failure-copy'
import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'
import type { BotGroupRuntime } from './bot-group-runtime'

/** Keep an older thread's inherited audience before the original room's default changes. */
export function pinBotGroupThreadReplies(group: BotGroup): BotGroup {
  return {
    ...group,
    ...(group.threads && {
      threads: group.threads.map((thread) => ({
        ...thread,
        replyMode: thread.replyMode ?? group.replyMode
      }))
    })
  }
}

/** A removed default replier leaves only mentions enabled in its own room. */
export function botGroupRepliesAfterMembershipChange(group: BotGroup): BotGroup {
  const keep = (
    replyMode: BotGroupReplyMode,
    members: readonly BotGroupMember[]
  ): BotGroupReplyMode =>
    replyMode.kind === 'bot' && !members.some((member) => member.botId === replyMode.botId)
      ? { kind: 'mentions' }
      : replyMode
  return {
    ...group,
    replyMode: keep(group.replyMode, group.members),
    ...(group.threads && {
      threads: group.threads.map((thread) => ({
        ...thread,
        replyMode: keep(thread.replyMode ?? group.replyMode, thread.members)
      }))
    })
  }
}

/** A revision-fenced owner edit; an unknown thread never falls back to editing the original room. */
export function setBotGroupReplies(
  groups: Pick<BotGroupRuntime, 'store' | 'queues' | 'changed'>,
  input: z.infer<typeof BotGroupSetReplies>
): Promise<BotGroup> {
  return runKeyedSerializedOperation(groups.queues, input.groupId, async () => {
    const previous = groups.store.get(input.groupId)
    if (previous.revision !== input.revision) {
      throw new BotFailureError('groupChanged')
    }
    const room = botGroupRoom(previous, input.threadId)
    const { replyMode } = input
    if (
      replyMode.kind === 'bot' &&
      !room.members.some((member) => member.botId === replyMode.botId)
    ) {
      throw new BotFailureError('groupReplierGone')
    }
    const group: BotGroup = input.threadId
      ? {
          ...previous,
          revision: previous.revision + 1,
          threads: previous.threads?.map((thread) =>
            thread.id === input.threadId ? { ...thread, replyMode } : thread
          )
        }
      : {
          ...pinBotGroupThreadReplies(previous),
          revision: previous.revision + 1,
          replyMode
        }
    groups.store.put(group)
    groups.changed(input.groupId)
    return group
  })
}
