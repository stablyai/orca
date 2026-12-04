// `bots.items.*`: a bot's items over RPC. Reads take `--bot` (whose list) or the calling chat's or
// run's bot; writes live in bots-items-write-methods, the owner's panel in bots-items-owner-methods.
import {
  BOT_ITEM_LIMITS,
  BOT_ITEM_OPEN_STATUSES,
  BOT_ITEM_STATUSES,
  botItemEventId,
  isOpenBotItemStatus,
  parseBotItemEventId,
  type BotItemStatus
} from '../../../../shared/bots/bot-items'
import type { Bot } from '../../../../shared/bot-types'
import {
  BotItemsList,
  BotItemsOwnerReassign,
  BotItemsReassign,
  BotItemsShow
} from '../../../../shared/rpc-contract/bots-items-params'
import { BotItemError } from '../../../bots/bot-item-error'
import { botHomeFolder } from '../../../bots/bot-home'
import { assertBotItemVersion } from '../../../bots/bot-items-edits'
import type { BotItemReassignTarget, BotItemRecord } from '../../../bots/bot-items-schema'
import { assertBotItemOwnerWrite } from '../../../bots/bot-items-tables'
import { botHomeMailSession } from '../../../bots/bot-mail-chat'
import { isBotOwnChat } from '../../../bots/bot-own-chat'
import { readAgentSessionRecordStore } from '../../orchestration/addressing/session-lineage/structured-session-lineage'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { defineMethod } from '../core'
import { botItemOwnerActor } from './bots-caller-gates'
import { itemsReader, itemsWriter } from './bots-items-caller'
import { BOT_ITEMS_OWNER_METHODS } from './bots-items-owner-methods'
import { BOT_ITEMS_WRITE_METHODS } from './bots-items-write-methods'
import {
  botNamed,
  pageSize,
  parseCursor,
  parseItemLink,
  resolveItem,
  writeResult,
  writerOf
} from './bots-items-write-support'
import { botChatAddress } from './orchestration/messaging/bot-chat-address'
import {
  botItemCountsForClient,
  botItemEventsForClient,
  botItemsForClient,
  botItemStatusesForClient
} from './bots-items-waiting-compat'

const LIST = defineMethod({
  name: 'bots.items.list',
  permission: 'workspace',
  params: BotItemsList,
  handler: async (params, context) => {
    const { runtime } = context
    runtime.bots.assertEnabled()
    const bot = itemsReader(params, context)
    const statuses: readonly BotItemStatus[] = params.statuses?.length
      ? botItemStatusesForClient(params.statuses, context)
      : params.all
        ? BOT_ITEM_STATUSES
        : BOT_ITEM_OPEN_STATUSES
    // `--here` is the calling chat, which only a bot's own chat has.
    const chatId = params.here
      ? itemsWriter(params.callerSessionId, context).actor.chatId
      : params.chat?.replace(/^chat:/, '')
    const limit = pageSize(params.limit, BOT_ITEM_LIMITS.listPage, BOT_ITEM_LIMITS.listPageMax)
    const cursor = parseCursor(params.cursor)
    const link = params.link !== undefined ? parseItemLink(params.link) : undefined
    const page = await runtime.botItems.store().list({
      botId: bot.id,
      statuses,
      ...(chatId !== undefined ? { chatIds: [chatId] } : {}),
      ...(link ? { link } : {}),
      limit: limit + 1,
      ...(cursor ? { cursor } : {})
    })
    const rows = page.items.slice(0, limit)
    const last = rows.at(-1)
    const more = page.items.length > limit && last
    return {
      botId: bot.id,
      botName: bot.name,
      items: botItemsForClient(await runtime.botItems.views(rows), context),
      counts: botItemCountsForClient(page.counts, context),
      ...(more ? { nextCursor: `${last.lastActivityAt}:${last.number}` } : {})
    }
  }
})

const SHOW = defineMethod({
  name: 'bots.items.show',
  permission: 'workspace',
  params: BotItemsShow,
  handler: async (params, context) => {
    const { runtime } = context
    runtime.bots.assertEnabled()
    const store = runtime.botItems.store()
    const record = await resolveItem(store, params.item)
    const after = params.after !== undefined ? parseBotItemEventId(params.after) : 0
    if (after === null) {
      throw new BotItemError('invalid_argument', '--after takes an event id such as e41.')
    }
    const limit = pageSize(params.limit, BOT_ITEM_LIMITS.eventsPage, BOT_ITEM_LIMITS.eventsPage)
    const view = await runtime.botItems.showView(record, after, limit + 1)
    const [item] = botItemsForClient([view.item], context)
    const { events } = view
    const page = events.slice(0, limit)
    const last = page.at(-1)
    return {
      item: item!,
      events: botItemEventsForClient(page, context),
      ...(events.length > limit && last ? { nextCursor: last.id } : {})
    }
  }
})

const WORKER_ASSIGNEE_REF = /^(dispatch:|orca_session_id:|term_|ctx_)/i
const SESSION_PREFIX = 'orca_session_id:'

async function resolveBotReassignTarget(
  runtime: OrcaRuntimeService,
  item: BotItemRecord,
  targetBot: Bot,
  requestedChat?: string
): Promise<Extract<BotItemReassignTarget, { kind: 'bot' }>> {
  if (requestedChat === undefined && targetBot.id === item.ownerBotId) {
    return { kind: 'bot', botId: targetBot.id, name: targetBot.name }
  }
  const raw =
    requestedChat !== undefined
      ? await botChatAddress(runtime, `bot:${targetBot.id}`, requestedChat)
      : await botHomeMailSession(runtime, targetBot)
  const sessionId = raw.startsWith(SESSION_PREFIX) ? raw.slice(SESSION_PREFIX.length) : raw
  if (requestedChat !== undefined) {
    const store = readAgentSessionRecordStore()
    const record = store?.getRecord(sessionId) ?? null
    if (!store || !record || !isBotOwnChat(record, runtime.getOrchestrationDb(), store)) {
      throw new BotItemError(
        'invalid_argument',
        'Items can only be reassigned to a bot chat, never an ephemeral worker.'
      )
    }
  }
  const { botItems } = runtime
  const chatId = botItems.chatRootOf(sessionId)
  const source = botItems.chatSource(
    targetBot,
    chatId,
    (id) => botItems.chatRootOf(id),
    botItems.chatTitleOf(chatId)
  )
  return { kind: 'bot', botId: targetBot.id, name: targetBot.name, chatId, source }
}

const botMaps = (bots: readonly Bot[]) => ({
  botNames: Object.fromEntries(bots.map((b) => [b.id, b.name])),
  botFolders: Object.fromEntries(bots.filter((b) => b.folder).map((b) => [b.id, botHomeFolder(b)]))
})

const REASSIGN = defineMethod({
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
    const bots = runtime.bots.list()
    let target: BotItemReassignTarget = { kind: 'owner' }
    if (to.toLowerCase() === 'owner') {
      if (params.chat !== undefined) {
        throw new BotItemError('invalid_argument', '--chat goes with a bot target, not owner.')
      }
    } else {
      const targetBot = botNamed(to, writer.bot, bots)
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
      ...botMaps(runtime.bots.list())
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

const OWNER_REASSIGN = defineMethod({
  name: 'bots.items.owner.reassign',
  permission: 'workspace',
  params: BotItemsOwnerReassign,
  handler: async (params, context) => {
    const actor = botItemOwnerActor(context)
    const { runtime } = context
    const { botItems } = runtime
    const store = botItems.store()
    const item = await resolveItem(store, params.item)
    if (!isOpenBotItemStatus(item.status)) {
      throw new BotItemError(
        'item_closed',
        `Item ${item.number} is ${item.status === 'done' ? 'done' : 'canceled'}; reopen it before reassigning.`
      )
    }
    const bots = runtime.bots.list()
    let target: BotItemReassignTarget = { kind: 'owner' }
    if (params.assignee.kind === 'bot') {
      const id = params.assignee.botId
      const targetBot = bots.find((e) => e.id === id)
      if (!targetBot) {
        throw new BotItemError('invalid_argument', 'No such bot on this computer.')
      }
      target = await resolveBotReassignTarget(runtime, item, targetBot)
    }
    const outcome = await store.reassign(item.uid, target, actor, {
      ...(params.note !== undefined ? { note: params.note } : {}),
      ...botMaps(runtime.bots.list())
    })
    const updated = (await store.get(item.uid)) ?? item
    botItems.changed(
      outcome.previousOwnerBotId && outcome.previousOwnerBotId !== updated.ownerBotId
        ? [{ uid: updated.uid, ownerBotId: outcome.previousOwnerBotId }, updated]
        : [updated]
    )
    if (outcome.eventId !== null && target.kind === 'bot') {
      await botItems.sendOwedMail()
    }
    const [view] = await botItems.views([updated])
    return {
      item: botItemsForClient([view!], context)[0]!,
      eventId: outcome.eventId === null ? null : botItemEventId(outcome.eventId),
      ...(outcome.unchanged ? { unchanged: true } : {})
    }
  }
})

export const BOT_ITEMS_METHODS = [
  ...BOT_ITEMS_WRITE_METHODS,
  REASSIGN,
  ...BOT_ITEMS_OWNER_METHODS,
  OWNER_REASSIGN,
  LIST,
  SHOW
]
