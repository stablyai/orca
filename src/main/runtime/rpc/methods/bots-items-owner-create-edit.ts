import { botItemEventId } from '../../../../shared/bots/bot-items'
import { SHARE_BY_BOT } from '../../../../shared/bots/bot-share-rpc-methods'
import {
  BotItemsOwnerAdd,
  BotItemsOwnerEdit
} from '../../../../shared/rpc-contract/bots-items-params'
import { BotItemError } from '../../../bots/bot-item-error'
import { botItemPeopleOfChat } from '../../../bots/bot-item-access'
import { botHomeMailSession } from '../../../bots/bot-mail-chat'
import { isBotOwnChat } from '../../../bots/bot-own-chat'
import { actingTeammateOf } from '../../../bots/team-share/bot-share-chats'
import { readAgentSessionRecordStore } from '../../orchestration/addressing/session-lineage/structured-session-lineage'
import { defineMethod } from '../core'
import { assertItemsOfBot, itemsViewerOf, ownerActor } from './bots-items-owner-person'
import { callerHomeOf } from './bots-caller-home'
import { botItemsForClient } from './bots-items-waiting-compat'
import { resolveItem } from './bots-items-write-support'
import { botChatAddress } from './orchestration/messaging/bot-chat-address'

export const BOT_ITEM_OWNER_ADD_METHOD = defineMethod({
  name: 'bots.items.owner.add',
  permission: 'workspace',
  share: SHARE_BY_BOT,
  params: BotItemsOwnerAdd,
  handler: async (params, context) => {
    const actor = ownerActor(context)
    const { runtime } = context
    runtime.bots.assertEnabled()
    const share = actingTeammateOf(context)
    if (share && params.botId !== share.botId) {
      throw new BotItemError('not_found', 'No such bot on this computer.')
    }
    const bot = runtime.bots.list().find((entry) => entry.id === params.botId)
    if (!bot) {
      throw new BotItemError('not_found', 'No such bot on this computer.')
    }
    const rawChat =
      params.chatId !== undefined
        ? await botChatAddress(runtime, `bot:${bot.id}`, params.chatId)
        : await botHomeMailSession(runtime, bot, callerHomeOf(share))
    const sid = rawChat.replace(/^orca_session_id:/, '')
    if (params.chatId !== undefined) {
      const records = readAgentSessionRecordStore()
      const rec = records?.getRecord(sid)
      if (!records || !rec || !isBotOwnChat(rec, runtime.getOrchestrationDb(), records)) {
        throw new BotItemError(
          'invalid_argument',
          'Items can only be created in a bot chat, never an ephemeral worker.'
        )
      }
    }
    const { botItems } = runtime
    const root = (id: string) => botItems.chatRootOf(id)
    const chatId = root(sid)
    const source = botItems.chatSource(bot, chatId, root, botItems.chatTitleOf(chatId))
    const actsForAccounts = botItemPeopleOfChat(runtime, chatId)
    const startImmediately = params.startImmediately ?? true
    const status = params.status ?? (startImmediately ? 'working' : 'planned')
    const shouldWake = startImmediately && !bot.paused
    const outcome = await botItems.store().ownerAdd(
      {
        ownerBotId: bot.id,
        chatId,
        source,
        actsForAccounts,
        title: params.title,
        ...(params.description !== undefined ? { description: params.description } : {}),
        ...(params.doneMeans !== undefined ? { doneMeans: params.doneMeans } : {}),
        status,
        mail: shouldWake,
        ...(params.requestId !== undefined ? { requestId: params.requestId } : {})
      },
      actor
    )
    const record = await botItems.store().get(outcome.uid)
    if (!record) {
      throw new BotItemError('not_found', 'Created item could not be read back.')
    }
    if (outcome.created) {
      botItems.changed([record])
    }
    if (outcome.woke) {
      await botItems.sendOwedMail()
    }
    const [item] = botItemsForClient(
      await botItems.views([record], false, true, itemsViewerOf(context)),
      context
    )
    return {
      item: item!,
      eventId: outcome.eventId === null ? null : botItemEventId(outcome.eventId),
      woke: outcome.woke
    }
  }
})

export const BOT_ITEM_OWNER_EDIT_METHOD = defineMethod({
  name: 'bots.items.owner.edit',
  permission: 'workspace',
  share: SHARE_BY_BOT,
  params: BotItemsOwnerEdit,
  handler: async (params, context) => {
    const actor = ownerActor(context)
    const { botItems } = context.runtime
    const store = botItems.store()
    const record = await resolveItem(store, params.item)
    assertItemsOfBot(params.botId, [record])
    const outcome = await store.ownerEdit(
      record.uid,
      {
        ...(params.expectedVersion !== undefined
          ? { expectedVersion: params.expectedVersion }
          : {}),
        ...(params.title !== undefined ? { title: params.title } : {}),
        ...(params.description !== undefined ? { description: params.description } : {}),
        ...(params.doneMeans !== undefined ? { doneMeans: params.doneMeans } : {})
      },
      actor
    )
    const updated = (await store.get(record.uid)) ?? record
    if (!outcome.unchanged) {
      botItems.changed([updated])
    }
    if (outcome.woke) {
      await botItems.sendOwedMail()
    }
    const [item] = botItemsForClient(
      await botItems.views([updated], false, true, itemsViewerOf(context)),
      context
    )
    return {
      item: item!,
      eventId: outcome.eventId === null ? null : botItemEventId(outcome.eventId),
      woke: outcome.woke
    }
  }
})
