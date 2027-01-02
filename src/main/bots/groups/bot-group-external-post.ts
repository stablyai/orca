// A post from a program outside Orca, in a room whose owner allows it. It starts no turn: members
// read it as quoted room history the next time they are asked.
import type { z } from 'zod'
import type { BotGroupMessage, BotGroupPostExternal } from '#shared/bots/groups/bot-group'
import { BotFailureError } from '#shared/bots/core/bot-failure-copy'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import type { BotGroupRuntime } from './bot-group-runtime'
import { markGroupUnread } from './bot-group-unread'

export function postExternalGroupMessage(
  groups: BotGroupRuntime,
  { groupId, threadId, messageId, name, text }: z.infer<typeof BotGroupPostExternal>
): Promise<BotGroupMessage> {
  return runKeyedSerializedOperation(groups.queues, groupId, async () => {
    const group = groups.store.room(groupId, threadId)
    if (!group.externalPosts) {
      throw new Error(
        'This room does not take posts from outside Orca. Its owner can allow them in Manage members.'
      )
    }
    const existing = groups.store.message(messageId)
    if (existing) {
      if (
        existing.groupId !== groupId ||
        existing.threadId !== threadId ||
        existing.external?.name !== name ||
        existing.text !== text
      ) {
        throw new BotFailureError('groupMessageIdReused')
      }
      return existing
    }
    const createdAt = Date.now()
    let stored!: BotGroupMessage
    groups.store.transaction(() => {
      stored = groups.store.append({
        id: messageId,
        groupId,
        ...(threadId ? { threadId } : {}),
        author: { kind: 'bot', id: `external:${name}`, name },
        external: { name },
        text,
        createdAt,
        turns: []
      })
      groups.store.setLatest(
        groupId,
        { authorName: name, text: sliceAtCodeUnitLimit(text, 500), at: createdAt },
        { post: stored.sequence }
      )
    })
    groups.changed(groupId)
    void markGroupUnread(groups.runtime, group.folderWorkspaceId, createdAt).catch(console.warn)
    return stored
  })
}
