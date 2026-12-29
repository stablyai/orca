// A comment from the bot that made an item for another bot with `--for`: sent to the item's chat as
// that bot's request, like the `--for` that made it, so the chain and whom the turn acts for travel
// with it. Written once the request is stored and before that chat is woken.
import { randomUUID } from 'node:crypto'
import { BotItemError } from '../../../../../bots/items/bot-item-error'
import {
  assertBotItemText,
  type BotItemWriteOutcome
} from '../../../../../bots/items/bot-items-input'
import { botItemMakerCommentMail } from '../../../../../bots/items/bot-items-mail-text'
import type { BotItemRecord } from '../../../../../bots/items/bot-items-schema'
import type { BotItemCommentImage } from '../../../../../../shared/bots/items/bot-items'
import type { RpcContext } from '../../../core'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { sendItemRequest } from './items-add'
import type { BotItemWriter } from './items-caller'
import { botChatTakingMail } from '../chats/chat-reach'

/** The item's original chat, required before a `--for` maker comments or admits files for it. */
export async function requireMakerCommentChat(
  runtime: OrcaRuntimeService,
  item: Pick<BotItemRecord, 'ownerBotId' | 'chatId' | 'number'>
): Promise<{ title: string | null; sessionId: string }> {
  const target = runtime.parts.bots.records.list().find((bot) => bot.id === item.ownerBotId)
  const chat = target ? await botChatTakingMail(runtime, target, item.chatId) : null
  if (!target || !chat) {
    // Never another chat: the comment is about this one's work.
    throw new BotItemError(
      'item_closed',
      `The chat item ${item.number} is in was closed, so nothing was sent. Ask ${target?.name ?? 'its bot'} with \`orca orchestration send --to bot:<name>\` instead.`
    )
  }
  return chat
}

export async function commentAsMaker(
  context: RpcContext,
  writer: BotItemWriter,
  item: BotItemRecord,
  text: string,
  images: readonly BotItemCommentImage[] = [],
  validatedChat?: { title: string | null; sessionId: string }
): Promise<BotItemWriteOutcome> {
  const { runtime } = context
  // Checked before the request goes, so a comment the store refuses is never sent.
  assertBotItemText('text', text)
  if (!text.trim() && images.length === 0) {
    throw new BotItemError('invalid_argument', 'A comment needs its text.')
  }
  const chat = validatedChat ?? (await requireMakerCommentChat(runtime, item))
  const sent = await sendItemRequest(context, {
    type: 'status',
    to: `orca_session_id:${chat.sessionId}`,
    chatPicked: true,
    messageId: `msg_item_${randomUUID().replaceAll('-', '')}`,
    ...botItemMakerCommentMail(item, writer.bot.name, text, images)
  })
  try {
    return await runtime.parts.bots.botItems.store().comment(item.uid, text, writer.actor, images)
  } finally {
    sent.nudge()
  }
}
