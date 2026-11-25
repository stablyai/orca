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
  BotItemChatOpenTarget,
  BotItemsList,
  BotItemsOwnerReassign,
  BotItemsReassign,
  BotItemsShow,
  type BotItemChatOpenTargetResult
} from '../../../../shared/rpc-contract/bots-items-params'
import { noteBotItemWrite } from '../../../bots/bot-item-chat-notes'
import { BotItemError } from '../../../bots/bot-item-error'
import { botItemListScope } from '../../../bots/bot-item-access'
import { botHomeFolder } from '../../../bots/bot-home'
import { assertBotItemVersion } from '../../../bots/bot-items-edits'
import type { BotItemReassignTarget, BotItemRecord } from '../../../bots/bot-items-schema'
import { assertBotItemOwnerWrite } from '../../../bots/bot-items-tables'
import { botHomeMailSession, botItemChatOpenTarget } from '../../../bots/bot-mail-chat'
import { isBotOwnChat } from '../../../bots/bot-own-chat'
import { actingTeammateOf } from '../../../bots/team-share/bot-share-chats'
import { SHARE_BY_BOT } from '../../../../shared/bots/bot-share-rpc-methods'
import { readAgentSessionRecordStore } from '../../orchestration/addressing/session-lineage/structured-session-lineage'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { defineMethod, type RpcContext } from '../core'
import { itemsAccess, itemsReader, itemsWriter } from './bots-items-caller'
import { assertItemsOfBot, ownerActor } from './bots-items-owner-person'
import { BOT_ITEMS_OWNER_METHODS } from './bots-items-owner-methods'
import { BOT_ITEMS_WRITE_METHODS } from './bots-items-write-methods'
import {
  botNamed,
  pageSize,
  parseCursor,
  parseItemLink,
  resolveItem,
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
  share: 'not-shared',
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
      ...botItemListScope(itemsAccess(context), params.everyone === true),
      ...(chatId !== undefined ? { chatIds: [chatId] } : {}),
      ...(link ? { link } : {}),
      ...(params.rootKey !== undefined ? { rootKey: params.rootKey } : {}),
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
      // Tells the CLI this host applied the filter.
      ...(params.rootKey !== undefined ? { rootKey: params.rootKey } : {}),
      ...(more ? { nextCursor: `${last.lastActivityAt}:${last.number}` } : {})
    }
  }
})

const SHOW = defineMethod({
  name: 'bots.items.show',
  permission: 'workspace',
  share: 'not-shared',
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

const WORKER_REF = /^(dispatch:|orca_session_id:|term_|ctx_)/i
function fail(code: BotItemError['code'], msg: string): never {
  throw new BotItemError(code, msg)
}

async function resolveBotReassignTarget(
  runtime: OrcaRuntimeService,
  item: BotItemRecord,
  bot: Bot,
  requestedChat?: string
): Promise<Extract<BotItemReassignTarget, { kind: 'bot' }>> {
  if (requestedChat === undefined && bot.id === item.ownerBotId) {
    return { kind: 'bot', botId: bot.id, name: bot.name }
  }
  const raw =
    requestedChat !== undefined
      ? await botChatAddress(runtime, `bot:${bot.id}`, requestedChat)
      : await botHomeMailSession(runtime, bot)
  const sid = raw.replace(/^orca_session_id:/, '')
  if (requestedChat !== undefined) {
    const s = readAgentSessionRecordStore()
    const rec = s?.getRecord(sid)
    if (!s || !rec || !isBotOwnChat(rec, runtime.getOrchestrationDb(), s)) {
      fail(
        'invalid_argument',
        'Items can only be reassigned to a bot chat, never an ephemeral worker.'
      )
    }
  }
  const { botItems } = runtime
  const root = (id: string) => botItems.chatRootOf(id)
  const chatId = root(sid)
  const source = botItems.chatSource(bot, chatId, root, botItems.chatTitleOf(chatId))
  return { kind: 'bot', botId: bot.id, name: bot.name, chatId, source }
}

async function runReassign(
  context: RpcContext,
  item: BotItemRecord,
  target: BotItemReassignTarget,
  actor: Parameters<ReturnType<OrcaRuntimeService['botItems']['store']>['reassign']>[2],
  base: { note?: string; expectedVersion?: number },
  writerSessionId?: string
) {
  const { runtime } = context
  const store = runtime.botItems.store()
  const metaOf = (id: string, fromOwner: boolean) => {
    const b = runtime.bots.list().find((e) => e.id === id)
    const dir = target.kind === 'bot' && target.botId !== id && b?.folder ? botHomeFolder(b) : ''
    const name = !fromOwner && b ? { fromBotName: b.name } : {}
    return { fromBotId: id, ...name, ...(dir ? { fromBotFolder: dir } : {}) }
  }
  const same =
    target.kind === 'owner'
      ? item.assigneeKind === 'owner'
      : !item.assigneeKind &&
        item.ownerBotId === target.botId &&
        (!target.chatId || item.chatId === target.chatId)
  const first = same ? { fromBotId: '' } : metaOf(item.ownerBotId, item.assigneeKind === 'owner')
  let out = await store.reassign(item.uid, target, actor, { ...base, ...first })
  if (out.retryOwnerBotId) {
    const stale = target.kind === 'bot' && !target.chatId && out.retryOwnerBotId !== target.botId
    const next = stale ? null : { ...base, ...metaOf(out.retryOwnerBotId, false) }
    out = next ? await store.reassign(item.uid, target, actor, next) : out
    if (out.retryOwnerBotId) {
      fail('item_changed', 'This item changed while reassigning it; try again.')
    }
  }
  if (out.unchanged) {
    const [shown] = botItemsForClient(await runtime.botItems.views([item]), context)
    return { item: shown!, eventId: null, unchanged: true as const }
  }
  const updated = (await store.get(item.uid)) ?? item
  if (writerSessionId) {
    runtime.botItems.numbers.saw(updated.number)
  }
  const prev = out.previousOwnerBotId
  const moved = prev && prev !== updated.ownerBotId
  runtime.botItems.changed(moved ? [{ uid: updated.uid, ownerBotId: prev }, updated] : [updated])
  const [shown] = botItemsForClient(await runtime.botItems.views([updated]), context)
  if (writerSessionId && out.eventId !== null) {
    await noteBotItemWrite(store, writerSessionId, updated, out.eventId, shown!.links)
  }
  if (out.eventId !== null && target.kind === 'bot') {
    await runtime.botItems.sendOwedMail()
  }
  return { item: shown!, eventId: out.eventId === null ? null : botItemEventId(out.eventId) }
}

const REASSIGN = defineMethod({
  name: 'bots.items.reassign',
  permission: 'workspace',
  share: 'not-shared',
  params: BotItemsReassign,
  handler: async (params, context) => {
    const { runtime } = context
    const writer = writerOf(params, context)
    const item = await resolveItem(runtime.botItems.store(), params.item)
    assertBotItemOwnerWrite(item, writer.actor)
    assertBotItemVersion(item, params.expectedVersion)
    const to = params.to.trim()
    if (WORKER_REF.test(to)) {
      fail(
        'invalid_argument',
        'Items can only be reassigned to a bot (bot:<name>) or to owner, never an ephemeral worker. Keep workers as dispatch: links.'
      )
    }
    let target: BotItemReassignTarget = { kind: 'owner' }
    if (to.toLowerCase() === 'owner') {
      if (params.chat !== undefined) {
        fail('invalid_argument', '--chat goes with a bot target, not owner.')
      }
    } else {
      const targetBot = botNamed(to, writer.bot, runtime.bots.list())
      if (targetBot.id !== writer.bot.id && targetBot.paused) {
        fail(
          'invalid_argument',
          `${targetBot.name} is paused, so reassigning to it cannot wake it until its owner unpauses it.`
        )
      }
      target = await resolveBotReassignTarget(runtime, item, targetBot, params.chat)
    }
    return runReassign(
      context,
      item,
      target,
      writer.actor,
      { note: params.note, expectedVersion: params.expectedVersion },
      writer.sessionId
    )
  }
})

const OWNER_REASSIGN = defineMethod({
  name: 'bots.items.owner.reassign',
  permission: 'workspace',
  share: SHARE_BY_BOT,
  params: BotItemsOwnerReassign,
  handler: async (params, context) => {
    const actor = ownerActor(context)
    const { runtime } = context
    const item = await resolveItem(runtime.botItems.store(), params.item)
    assertItemsOfBot(params.botId, [item])
    if (!isOpenBotItemStatus(item.status)) {
      fail('item_closed', `Item ${item.number} is ${item.status}; reopen it before reassigning.`)
    }
    const { assignee } = params
    let target: BotItemReassignTarget = { kind: 'owner' }
    if (assignee.kind === 'bot') {
      const share = actingTeammateOf(context)
      if (share && assignee.botId !== share.botId) {
        return fail('not_found', 'No such bot on this computer.')
      }
      const bot = runtime.bots.list().find((e) => e.id === assignee.botId)
      if (!bot) {
        return fail('invalid_argument', 'No such bot on this computer.')
      }
      target = await resolveBotReassignTarget(runtime, item, bot)
    }
    return runReassign(context, item, target, actor, { note: params.note })
  }
})

const CHAT_OPEN_TARGET = defineMethod({
  name: 'bots.items.chatOpenTarget',
  permission: 'workspace',
  share: 'not-shared',
  params: BotItemChatOpenTarget,
  handler: async (params, { runtime }): Promise<BotItemChatOpenTargetResult> => {
    runtime.bots.assertEnabled()
    const item = await resolveItem(runtime.botItems.store(), params.item)
    const bot = runtime.bots.list().find((entry) => entry.id === item.ownerBotId)
    return { sessionId: bot ? await botItemChatOpenTarget(runtime, bot, item) : item.chatId }
  }
})

export const BOT_ITEMS_METHODS = [
  ...BOT_ITEMS_WRITE_METHODS,
  REASSIGN,
  ...BOT_ITEMS_OWNER_METHODS,
  OWNER_REASSIGN,
  LIST,
  SHOW,
  CHAT_OPEN_TARGET
]
