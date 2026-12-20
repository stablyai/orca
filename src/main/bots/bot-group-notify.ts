// Display-only notices posted into a bot group by an authorized local script (#72294).
// Never wakes members, ignores @mentions and replyMode, and stays out of bot turn context.

import type { z } from 'zod'
import { BotFailureError } from '../../shared/bots/bot-failure-copy'
import type { BotGroup, BotGroupMessage, BotGroupNotify } from '../../shared/bots/bot-group'
import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'
import { normalizeSilentChatNoticeLabel } from '../../shared/native-chat/transcript/notices/silent-chat-notice'
import { botGroupMessageSummary } from './bot-group-attachments'
import type { BotGroupRuntime } from './bot-group-runtime'

export const BOT_GROUP_DEFAULT_NOTICE_LABEL = 'Local automation'

export type NotifyBotGroupResult = {
  message: BotGroupMessage
  deduped: boolean
}

export function botGroupNoticeMessageId(idempotencyKey: string): string {
  return `notice:${idempotencyKey}`
}

function resolveGroupBySelector(groups: BotGroupRuntime, selector: string): BotGroup {
  const all = groups.store.list()
  const key = selector.toLowerCase()
  const found =
    all.find((entry) => entry.id === selector) ??
    all.find((entry) => entry.name.toLowerCase() === key)
  if (!found) {
    throw new Error(`No bot group matching "${selector}".`)
  }
  return found
}

/** Appends a display-only notice to a group room without waking any bot or starting a turn. */
export async function notifyBotGroup(
  groups: BotGroupRuntime,
  input: z.infer<typeof BotGroupNotify>
): Promise<NotifyBotGroupResult> {
  groups.runtime.bots.assertEnabled()
  const targetGroup = resolveGroupBySelector(groups, input.groupId)
  const label = normalizeSilentChatNoticeLabel(input.label) ?? BOT_GROUP_DEFAULT_NOTICE_LABEL
  const messageId = botGroupNoticeMessageId(input.id)
  const result = await runKeyedSerializedOperation(groups.queues, targetGroup.id, async () => {
    const group = groups.store.get(targetGroup.id)
    if (group.localNotices?.enabled !== true) {
      throw new Error(
        `Local script notices are not enabled for group "${group.name}". Enable them in the group's settings in Orca.`
      )
    }
    if (input.threadId) {
      groups.store.room(group.id, input.threadId)
    }
    const existing = groups.store.message(messageId)
    if (existing) {
      const existingLabel =
        existing.author.kind === 'notice'
          ? (existing.author.label ?? BOT_GROUP_DEFAULT_NOTICE_LABEL)
          : null
      if (
        existing.groupId === group.id &&
        existing.threadId === input.threadId &&
        existing.author.kind === 'notice' &&
        existing.text === input.text &&
        existingLabel === label
      ) {
        return { message: existing, deduped: true }
      }
      throw new BotFailureError('groupMessageIdReused')
    }
    const stored = groups.store.append(
      {
        id: messageId,
        groupId: group.id,
        ...(input.threadId ? { threadId: input.threadId } : {}),
        author: { kind: 'notice', label, idempotencyKey: input.id },
        text: input.text,
        createdAt: Date.now(),
        turns: []
      },
      new Map(),
      botGroupMessageSummary
    )
    return { message: stored, deduped: false }
  })
  if (!result.deduped) {
    groups.changed(result.message.groupId)
  }
  return result
}

export function botGroupLocalNoticesField(
  previous: { enabled: boolean; updatedAt: number } | undefined,
  enabled: boolean | undefined
): { localNotices?: { enabled: boolean; updatedAt: number } } {
  const localNotices = enabled === undefined ? previous : { enabled, updatedAt: Date.now() }
  return localNotices ? { localNotices } : {}
}
