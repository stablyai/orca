// `bots.items.reassign` (bot CLI) and `bots.items.owner.reassign` (desktop / paired phone):
// hand an open item to another long-lived bot (waking it) or to the human owner (without waking a bot).
import { botItemEventId } from '../../../../shared/bots/bot-items'
import {
  BotItemsOwnerReassign,
  BotItemsReassign
} from '../../../../shared/rpc-contract/bots-items-params'
import { BotItemError } from '../../../bots/bot-item-error'
import { assertBotItemVersion } from '../../../bots/bot-items-edits'
import { assertBotItemOwnerWrite } from '../../../bots/bot-items-tables'
import type { BotItemReassignTarget } from '../../../bots/bot-items-writes'
import { botHomeMailSession } from '../../../bots/bot-mail-chat'
import type { Bot } from '../../../../shared/bot-types'
import type { BotItemRecord } from '../../../bots/bot-items-schema'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { defineMethod } from '../core'
import { botItemOwnerActor } from './bots-caller-gates'
import { botChatAddress } from './orchestration/messaging/bot-chat-address'
import { botItemsForClient } from './bots-items-waiting-compat'
import { botNamed, resolveItem, writeResult, writerOf } from './bots-items-write-support'

const WORKER_ASSIGNEE_REF = /^(dispatch:|orca_session_id:|term_|ctx_)/i
const SESSION_PREFIX = 'orca_session_id:'

async function resolveBotReassignTarget(
  runtime: OrcaRuntimeService,
  item: BotItemRecord,
  targetBot: Bot,
  requestedChat?: string
): Promise<Extract<BotItemReassignTarget, { kind: 'bot' }>> {
  let chatId = item.chatId
  let source = item.source
  if (requestedChat !== undefined) {
    const address = await botChatAddress(runtime, `bot:${targetBot.name}`, requestedChat)
    const sessionId = address.startsWith(SESSION_PREFIX)
      ? address.slice(SESSION_PREFIX.length)
      : address
    chatId = runtime.botItems.chatRootOf(sessionId)
    source = runtime.botItems.chatSource(
      targetBot,
      chatId,
      (id) => runtime.botItems.chatRootOf(id),
      runtime.botItems.chatTitleOf(chatId)
    )
  } else if (targetBot.id !== item.ownerBotId) {
    const home = await botHomeMailSession(runtime, targetBot)
    chatId = runtime.botItems.chatRootOf(home)
    source = runtime.botItems.chatSource(
      targetBot,
      chatId,
      (id) => runtime.botItems.chatRootOf(id),
      runtime.botItems.chatTitleOf(chatId)
    )
  }
  return { kind: 'bot', botId: targetBot.id, name: targetBot.name, chatId, source }
}

export const BOT_ITEM_REASSIGN_METHOD = defineMethod({
  name: 'bots.items.reassign',
  permission: 'workspace',
  params: BotItemsReassign,
  handler: async (params, context) => {
    const { runtime } = context
    const writer = writerOf(params, context)
    const store = runtime.botItems.store()
    const item = await resolveItem(store, params.item)
    assertBotItemOwnerWrite(item, writer.actor)
    assertBotItemVersion(item, params.expectedVersion)
    const to = params.to.trim()
    if (WORKER_ASSIGNEE_REF.test(to)) {
      throw new BotItemError(
        'invalid_argument',
        'Items can only be reassigned to a bot (bot:<name>) or to owner, never an ephemeral worker. Keep workers as dispatch: links.'
      )
    }
    let target: BotItemReassignTarget
    if (to.toLowerCase() === 'owner') {
      if (params.chat !== undefined) {
        throw new BotItemError('invalid_argument', '--chat goes with a bot target, not owner.')
      }
      target = { kind: 'owner' }
    } else {
      const targetBot = botNamed(to, writer.bot, runtime.bots.list())
      if (targetBot.id !== writer.bot.id && targetBot.paused) {
        throw new BotItemError(
          'invalid_argument',
          `${targetBot.name} is paused, so reassigning to it cannot wake it until its owner unpauses it.`
        )
      }
      target = await resolveBotReassignTarget(runtime, item, targetBot, params.chat)
    }
    const outcome = await store.reassign(item.uid, target, writer.actor, {
      ...(params.note !== undefined ? { note: params.note } : {}),
      ...(params.expectedVersion !== undefined ? { expectedVersion: params.expectedVersion } : {}),
      fromBotName: writer.bot.name
    })
    if (
      outcome.previousOwnerBotId &&
      target.kind === 'bot' &&
      outcome.previousOwnerBotId !== target.botId
    ) {
      runtime.botItems.changed([{ uid: outcome.uid, ownerBotId: outcome.previousOwnerBotId }])
    }
    return writeResult(context, outcome, writer)
  }
})

export const BOT_ITEM_OWNER_REASSIGN_METHOD = defineMethod({
  name: 'bots.items.owner.reassign',
  permission: 'workspace',
  params: BotItemsOwnerReassign,
  handler: async (params, context) => {
    const actor = botItemOwnerActor(context)
    const { runtime } = context
    const { botItems } = runtime
    const store = botItems.store()
    const item = await resolveItem(store, params.item)
    const bots = runtime.bots.list()
    const fromBotName = bots.find((entry) => entry.id === item.ownerBotId)?.name ?? null
    const { assignee } = params
    let target: BotItemReassignTarget
    if (assignee.kind === 'owner') {
      target = { kind: 'owner' }
    } else {
      const targetBot = bots.find((entry) => entry.id === assignee.botId)
      if (!targetBot) {
        throw new BotItemError('invalid_argument', 'No such bot on this computer.')
      }
      target = await resolveBotReassignTarget(runtime, item, targetBot)
    }
    const outcome = await store.reassign(item.uid, target, actor, {
      ...(params.note !== undefined ? { note: params.note } : {}),
      fromBotName
    })
    const updated = (await store.get(item.uid)) ?? item
    const changed =
      outcome.previousOwnerBotId && outcome.previousOwnerBotId !== updated.ownerBotId
        ? [{ uid: updated.uid, ownerBotId: outcome.previousOwnerBotId }, updated]
        : [updated]
    botItems.changed(changed)
    if (outcome.eventId !== null && target.kind === 'bot') {
      await botItems.sendOwedMail()
    }
    const [view] = await botItems.views([updated])
    const [shown] = botItemsForClient([view!], context)
    return {
      item: shown!,
      eventId: outcome.eventId === null ? null : botItemEventId(outcome.eventId),
      ...(outcome.unchanged ? { unchanged: true } : {})
    }
  }
})
