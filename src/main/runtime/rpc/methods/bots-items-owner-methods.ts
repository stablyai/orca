// `bots.items.owner.*`: the owner's panel, on the desktop or a paired phone; an agent's CLI is refused.
// Every comment and status change mails the item's chat, one mail per action and chat; a snooze mails none.
import {
  BOT_ITEM_LIMITS,
  BOT_ITEM_OPEN_STATUSES,
  BOT_ITEM_STATUSES,
  botItemEventId,
  parseBotItemEventId
} from '../../../../shared/bots/bot-items'
import {
  BotItemsOwnerList,
  BotItemsOwnerMark,
  BotItemsOwnerOpened,
  BotItemsOwnerPriority,
  BotItemsOwnerShow,
  BotItemsOwnerSnooze,
  BotItemsOwnerStatus
} from '../../../../shared/rpc-contract/bots-items-params'
import { BotItemError } from '../../../bots/bot-item-error'
import {
  mergeBotItemActivityMarks,
  sameBotItemActivityMarks
} from '../../../../shared/bots/bot-item-activity-marks'
import type { BotItemRecord } from '../../../bots/bot-items-schema'
import type { BotItemsRemote } from '../../../bots/bot-items-ops'
import { defineMethod } from '../core'
import { botItemOwnerActor } from './bots-caller-gates'
import { BOT_ITEM_OWNER_COMMENT_METHOD } from './bots-items-owner-comment'
import { parseCursor, resolveItem } from './bots-items-write-support'
import {
  botItemCountsForClient,
  botItemEventsForClient,
  botItemsForClient,
  readsPriority
} from './bots-items-waiting-compat'

/** Every open item of the bot (or its chats), however many, read a page at a time. */
async function allOpenItems(
  store: BotItemsRemote,
  botId: string,
  chat: { chatIds?: readonly string[] }
): Promise<BotItemRecord[]> {
  const open: BotItemRecord[] = []
  let cursor: { at: number; number: number } | undefined
  for (;;) {
    const page = await store.list({
      botId,
      ...chat,
      statuses: BOT_ITEM_OPEN_STATUSES,
      limit: BOT_ITEM_LIMITS.listPageMax + 1,
      ...(cursor ? { cursor } : {})
    })
    open.push(...page.items.slice(0, BOT_ITEM_LIMITS.listPageMax))
    const last = page.items[BOT_ITEM_LIMITS.listPageMax - 1]
    if (page.items.length <= BOT_ITEM_LIMITS.listPageMax || !last) {
      return open
    }
    cursor = { at: last.lastActivityAt, number: last.number }
  }
}

const LIST = defineMethod({
  name: 'bots.items.owner.list',
  permission: 'workspace',
  params: BotItemsOwnerList,
  handler: async (params, context) => {
    botItemOwnerActor(context)
    const { botItems } = context.runtime
    const store = botItems.store()
    // An older client names one chat; a group's panel names its rooms' member sessions.
    const chatIds = params.chatIds ?? (params.chatId !== undefined ? [params.chatId] : undefined)
    const chat = chatIds ? { chatIds } : {}
    // Read after the rows, so a mark another device moved meanwhile is the one sent.
    const seenEventId = (): string =>
      botItemEventId(
        context.runtime.bots.list().find((bot) => bot.id === params.botId)?.itemsSeen ?? 0
      )
    if (params.uids) {
      // What a notice named: those items (an absent one is deleted or out of scope), with the counts.
      const named = await store.list({
        botId: params.botId,
        ...chat,
        statuses: BOT_ITEM_STATUSES,
        uids: params.uids,
        limit: params.uids.length
      })
      return {
        items: botItemsForClient(await botItems.views(named.items, params.summary), context),
        counts: botItemCountsForClient(named.counts, context),
        seenEventId: seenEventId()
      }
    }
    // Every open item, then closed ones a page at a time; a Closed page asked alone skips the open.
    const closedCursor = parseCursor(params.closedCursor)
    const open =
      closedCursor && params.closedOnly ? [] : await allOpenItems(store, params.botId, chat)
    const pageSize = params.closedLimit ?? BOT_ITEM_LIMITS.listPage
    const closed = await store.list({
      botId: params.botId,
      ...chat,
      statuses: ['done', 'canceled'],
      limit: pageSize + 1,
      ...(closedCursor ? { cursor: closedCursor } : {})
    })
    const closedRows = closed.items.slice(0, pageSize)
    const lastClosed = closedRows.at(-1)
    // An item closed between the two reads is in both: once, as Closed.
    const closedUids = new Set(closedRows.map((item) => item.uid))
    const stillOpen = open.filter((item) => !closedUids.has(item.uid))
    return {
      items: botItemsForClient(
        await botItems.views([...stillOpen, ...closedRows], params.summary),
        context
      ),
      counts: botItemCountsForClient(closed.counts, context),
      seenEventId: seenEventId(),
      ...(closed.items.length > pageSize && lastClosed
        ? { nextClosedCursor: `${lastClosed.lastActivityAt}:${lastClosed.number}` }
        : {})
    }
  }
})

const SHOW = defineMethod({
  name: 'bots.items.owner.show',
  permission: 'workspace',
  params: BotItemsOwnerShow,
  handler: async (params, context) => {
    botItemOwnerActor(context)
    const { botItems } = context.runtime
    const record = await resolveItem(botItems.store(), params.item)
    const after = params.after !== undefined ? parseBotItemEventId(params.after) : 0
    const before = params.before !== undefined ? parseBotItemEventId(params.before) : 0
    if (after === null || before === null) {
      throw new BotItemError('invalid_argument', 'after and before take an event id such as e41.')
    }
    const limit = BOT_ITEM_LIMITS.eventsPage
    const [item] = botItemsForClient(await botItems.views([record], false, true), context)
    const hidesPriority = !readsPriority(context)
    const visibleLast = record.lastNonPriorityEventId ?? record.lastEventId
    if (params.newest) {
      // Older clients skip trailing hidden priority-only events so initial open shows visible history.
      const effectiveBefore =
        hidesPriority && before === 0 && visibleLast < record.lastEventId ? visibleLast + 1 : before
      // The newest page; `earlierCursor` pages back from its oldest event.
      const events = await botItems.eventsBefore(record.uid, effectiveBefore, limit + 1)
      const page = events.slice(-limit)
      const first = page[0]
      return {
        item: item!,
        events: botItemEventsForClient(page, context),
        ...(events.length > limit && first ? { earlierCursor: first.id } : {})
      }
    }
    if (hidesPriority && after >= visibleLast) {
      return { item: item!, events: [] }
    }
    const events = await botItems.events(record.uid, after, limit + 1)
    const page = events.slice(0, limit)
    const last = page.at(-1)
    const lastId = last ? (parseBotItemEventId(last.id) ?? 0) : 0
    const hasMore =
      events.length > limit && last !== undefined && (!hidesPriority || lastId < visibleLast)
    return {
      item: item!,
      events: botItemEventsForClient(page, context),
      ...(hasMore ? { nextCursor: last.id } : {})
    }
  }
})

const STATUS = defineMethod({
  name: 'bots.items.owner.status',
  permission: 'workspace',
  params: BotItemsOwnerStatus,
  handler: async (params, context) => {
    const actor = botItemOwnerActor(context)
    const { botItems } = context.runtime
    const store = botItems.store()
    const items = await Promise.all(params.items.map((ref) => resolveItem(store, ref)))
    const uids = items.map((item) => item.uid)
    const result = await store.ownerStatus(
      {
        uids,
        to: params.status,
        ...(params.reason !== undefined ? { reason: params.reason } : {}),
        ...(params.note !== undefined ? { note: params.note } : {}),
        ...(params.comment !== undefined ? { comment: params.comment } : {})
      },
      actor
    )
    botItems.changed(items)
    await botItems.sendOwedMail()
    return {
      items: result.items.map((entry) => ({
        uid: entry.uid,
        eventId: entry.eventId === null ? null : botItemEventId(entry.eventId),
        woke: entry.woke
      }))
    }
  }
})

const SNOOZE = defineMethod({
  name: 'bots.items.owner.snooze',
  permission: 'workspace',
  params: BotItemsOwnerSnooze,
  handler: async (params, context) => {
    const actor = botItemOwnerActor(context)
    const { botItems } = context.runtime
    const store = botItems.store()
    const items = await Promise.all(params.items.map((entry) => resolveItem(store, entry.item)))
    const result = await store.ownerSnooze(
      {
        items: items.map((item, index) => ({
          uid: item.uid,
          othersLastEventId: parseBotItemEventId(params.items[index]!.othersLastEventId) ?? 0
        })),
        until: params.until
      },
      actor
    )
    botItems.changed(items)
    return {
      items: result.items.map((entry) => ({
        uid: entry.uid,
        eventId: entry.eventId === null ? null : botItemEventId(entry.eventId)
      }))
    }
  }
})

const PRIORITY = defineMethod({
  name: 'bots.items.owner.priority',
  permission: 'workspace',
  params: BotItemsOwnerPriority,
  handler: async (params, context) => {
    const actor = botItemOwnerActor(context)
    const { botItems } = context.runtime
    const store = botItems.store()
    const items = await Promise.all(params.items.map((ref) => resolveItem(store, ref)))
    const outcomes: { uid: string; eventId: string | null }[] = []
    const changedItems: BotItemRecord[] = []
    for (const item of items) {
      const outcome = await store.set(item.uid, { priority: params.priority }, actor)
      outcomes.push({
        uid: outcome.uid,
        eventId: outcome.eventId === null ? null : botItemEventId(outcome.eventId)
      })
      if (outcome.eventId !== null) {
        changedItems.push(item)
      }
    }
    if (changedItems.length > 0) {
      botItems.changed(changedItems)
    }
    return { items: outcomes }
  }
})

const OPENED = defineMethod({
  name: 'bots.items.owner.opened',
  permission: 'workspace',
  params: BotItemsOwnerOpened,
  handler: async (params, context) => {
    botItemOwnerActor(context)
    const { runtime } = context
    const requested =
      params.seenEventId !== undefined ? parseBotItemEventId(params.seenEventId) : null
    if (params.seenEventId !== undefined && requested === null) {
      throw new BotItemError('invalid_argument', 'seenEventId takes an event id such as e41.')
    }
    const latest = await runtime.botItems.store().latestEventId(params.botId)
    const target = requested !== null ? Math.min(requested, latest) : latest
    const saved = runtime.bots.list().find((bot) => bot.id === params.botId)?.itemsSeen ?? 0
    // One cursor per bot in its settings, so the desktop and a paired phone agree.
    const seen =
      target > saved
        ? ((
            await runtime.bots.update(params.botId, (bot) => ({
              itemsSeen: Math.max(bot.itemsSeen ?? 0, target)
            }))
          ).itemsSeen ?? target)
        : saved
    return { seenEventId: botItemEventId(seen) }
  }
})

// Activity's read / clear / unread per item, kept on the bot so the desktop, a paired desktop and the phone agree.
const MARK = defineMethod({
  name: 'bots.items.owner.mark',
  permission: 'workspace',
  params: BotItemsOwnerMark,
  handler: async (params, context) => {
    botItemOwnerActor(context)
    const bot = await context.runtime.bots.update(params.botId, (current) => {
      const marks = mergeBotItemActivityMarks(
        current.itemActivityMarks,
        params.marks,
        current.itemsSeen ?? 0
      )
      // Nothing changed: no bot write, and no bot notice making every client re-read the list.
      return sameBotItemActivityMarks(current.itemActivityMarks ?? {}, marks)
        ? null
        : { itemActivityMarks: marks }
    })
    return { marks: bot.itemActivityMarks ?? {} }
  }
})

export const BOT_ITEMS_OWNER_METHODS = [
  LIST,
  SHOW,
  BOT_ITEM_OWNER_COMMENT_METHOD,
  STATUS,
  SNOOZE,
  PRIORITY,
  OPENED,
  MARK
]
