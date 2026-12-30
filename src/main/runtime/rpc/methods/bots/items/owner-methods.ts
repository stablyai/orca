// `bots.items.owner.*`: the owner's panel, on the desktop or a paired phone; an agent's CLI is refused.
// Every comment and status change mails the item's chat (an answer: the chat that asked), one mail per
// action and chat; a snooze mails none.
import {
  BOT_ITEM_LIMITS,
  botItemEventId,
  parseBotItemEventId
} from '../../../../../../shared/bots/items/bot-items'
import {
  BotItemsOwnerList,
  BotItemsOwnerMark,
  BotItemsOwnerOpened,
  BotItemsOwnerReleaseCleanupHold,
  BotItemsOwnerShow,
  BotItemsOwnerSnooze,
  BotItemsOwnerStatus
} from '../../../../../../shared/rpc-contract/bots-items-params'
import { BotItemError } from '../../../../../bots/items/bot-item-error'
import { readOwnerStatusCloseInputs } from '../../../../../bots/items/bot-item-passive-wake'
import { closeFinishedBotChat } from '../../../../../bots/chats/bot-finished-chat-close'
import {
  BOT_ITEM_ACTIVITY_MARKS_PER_BOT,
  mergeBotItemActivityMarks
} from '../../../../../../shared/bots/items/bot-item-activity-marks'
import { defineMethod } from '../../../core'
import {
  currentBotItemMarkFacts,
  prunedBotItemActivityMarks,
  readBotItemMarkFacts,
  withBotItemMarkWrites
} from './owner-mark-prune'
import { BOT_ITEM_OWNER_COMMENT_METHOD } from './owner-comment'
import { SHARE_BY_BOT } from '../../../../../../shared/bots/sharing/bot-share-rpc-methods'
import {
  assertItemsOfBot,
  itemsSeenOf,
  itemsViewerOf,
  itemMarksOf,
  itemMarksChange,
  itemsClearedOf,
  itemsClearToOf,
  markItemsSeen,
  ownerActor
} from './owner-person'
import { resolveItem } from './write-support'
import { releaseBotItemCleanupHold } from './release-cleanup-hold'
import { listOwnerItems } from './owner-reads'
import { botItemEventsForClient, botItemsForClient } from './waiting-compat'
import type { AddedReplyField } from '#shared/rpc-contract/added-reply-field'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { MEMBER_SCOPED } from '../../../callers/rpc-method-callers'

type ShownItem = Extract<RpcResultByMethod['bots.items.owner.show'], { item: object }>
type ShowAdds<Field extends keyof ShownItem> = AddedReplyField<ShownItem, Field>
type MarkReply = RpcResultByMethod['bots.items.owner.mark']
type MarkAdds<Field extends keyof MarkReply> = AddedReplyField<MarkReply, Field>

const LIST = defineMethod({
  name: 'bots.items.owner.list',
  permission: 'workspace',
  share: SHARE_BY_BOT,
  callers: { phone: 'execution-host', teammate: MEMBER_SCOPED },
  params: BotItemsOwnerList,
  handler: listOwnerItems
})

// Enough to find a comment just sent; one under more events shows no waiting card.
const RECENT_EVENTS = 10

const SHOW = defineMethod({
  name: 'bots.items.owner.show',
  permission: 'workspace',
  share: SHARE_BY_BOT,
  callers: { phone: 'execution-host', teammate: MEMBER_SCOPED },
  params: BotItemsOwnerShow,
  handler: async (params, context) => {
    ownerActor(context)
    const { botItems } = context.runtime.parts.bots
    const after = params.after !== undefined ? parseBotItemEventId(params.after) : 0
    const before = params.before !== undefined ? parseBotItemEventId(params.before) : 0
    if (after === null || before === null) {
      throw new BotItemError('invalid_argument', 'after and before take an event id such as e41.')
    }
    const limit = BOT_ITEM_LIMITS.eventsPage
    const newest = params.newest === true
    const eventsOnly = params.eventsOnly === true
    const query = {
      ref: params.item,
      botId: params.botId,
      newest,
      before,
      after,
      limit,
      recentLimit: RECENT_EVENTS,
      viewer: itemsViewerOf(context),
      eventsOnly
    }
    const {
      record,
      item: view,
      events,
      commentMail,
      workersTimedOut
    } = await botItems.ownerShow(query, {
      orchestrationDb: () => {
        const { orchestration } = context.runtime.parts
        return (
          orchestration.openedDb ??
          orchestration.orchestrationDbPath() ??
          orchestration.getOrchestrationDb()
        )
      }
    })
    assertItemsOfBot(params.botId, [record])
    const page = newest ? events.slice(-limit) : events.slice(0, limit)
    const cursor = newest
      ? events.length > limit && page[0]
        ? ({ earlierCursor: page[0].id } satisfies ShowAdds<'earlierCursor'>)
        : {}
      : events.length > limit && page.at(-1)
        ? ({ nextCursor: page.at(-1)!.id } satisfies ShowAdds<'nextCursor'>)
        : {}
    const clientEvents = botItemEventsForClient(page, context)
    if (eventsOnly) {
      return { events: clientEvents, ...cursor }
    }
    const [item] = botItemsForClient([view!], context)
    if (commentMail && item) {
      item.commentMail = commentMail
    }
    return {
      item: item!,
      events: clientEvents,
      ...cursor,
      ...(workersTimedOut
        ? ({ workersTimedOut: true as const } satisfies ShowAdds<'workersTimedOut'>)
        : {})
    }
  }
})

const STATUS = defineMethod({
  name: 'bots.items.owner.status',
  permission: 'workspace',
  share: SHARE_BY_BOT,
  callers: { phone: 'execution-host', teammate: MEMBER_SCOPED },
  params: BotItemsOwnerStatus,
  handler: async (params, context) => {
    const actor = ownerActor(context)
    const { botItems } = context.runtime.parts.bots
    const { items, uids, inactiveWorkLinks } = await readOwnerStatusCloseInputs(
      botItems,
      params,
      assertItemsOfBot
    )
    const result = await botItems.store().ownerStatus(
      {
        uids,
        to: params.status,
        ...(params.reason !== undefined ? { reason: params.reason } : {}),
        ...(params.note !== undefined ? { note: params.note } : {}),
        ...(params.comment !== undefined ? { comment: params.comment } : {}),
        ...(inactiveWorkLinks ? { inactiveWorkLinks } : {})
      },
      actor
    )
    botItems.changed(items)
    await botItems.sendOwedMail()
    if (params.status === 'done' || params.status === 'canceled') {
      const targets = new Map<string, { botId: string; chatId: string }>()
      items.forEach((item, index) => {
        if (result.items[index]?.eventId !== null) {
          targets.set(`${item.ownerBotId}:${item.chatId}`, {
            botId: item.ownerBotId,
            chatId: item.chatId
          })
        }
      })
      for (const { botId, chatId } of targets.values()) {
        void closeFinishedBotChat(context.runtime, botId, chatId, 'task').catch((error: unknown) =>
          console.warn('[bots] could not close finished task chat', error)
        )
      }
    }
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
  share: SHARE_BY_BOT,
  callers: { phone: 'execution-host', teammate: MEMBER_SCOPED },
  params: BotItemsOwnerSnooze,
  handler: async (params, context) => {
    const actor = ownerActor(context)
    const { botItems } = context.runtime.parts.bots
    const store = botItems.store()
    const items = await Promise.all(params.items.map((entry) => resolveItem(store, entry.item)))
    assertItemsOfBot(params.botId, items)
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

const RELEASE_CLEANUP_HOLD = defineMethod({
  name: 'bots.items.owner.releaseCleanupHold',
  permission: 'workspace',
  share: SHARE_BY_BOT,
  callers: { phone: 'execution-host', teammate: MEMBER_SCOPED },
  params: BotItemsOwnerReleaseCleanupHold,
  handler: async (params, context) => {
    const actor = ownerActor(context)
    const { botItems } = context.runtime.parts.bots
    const store = botItems.store()
    const item = await resolveItem(store, params.item)
    assertItemsOfBot(params.botId, [item])
    const outcome = await releaseBotItemCleanupHold({
      context,
      item,
      checkout: params.checkout,
      actor,
      ...(params.reason !== undefined ? { reason: params.reason } : {})
    })
    const updated = (await store.get(item.uid)) ?? item
    if (outcome.eventId !== null) {
      botItems.changed([updated])
      await botItems.sendOwedMail()
    }
    const [shown] = botItemsForClient(await botItems.views([updated]), context)
    return {
      item: shown!,
      eventId: outcome.eventId === null ? null : botItemEventId(outcome.eventId),
      ...(outcome.unchanged ? { unchanged: true } : {}),
      ...(outcome.released ? { released: outcome.released } : {})
    }
  }
})

const OPENED = defineMethod({
  name: 'bots.items.owner.opened',
  permission: 'workspace',
  share: SHARE_BY_BOT,
  callers: { phone: 'execution-host', teammate: MEMBER_SCOPED },
  params: BotItemsOwnerOpened,
  handler: async (params, context) => {
    ownerActor(context)
    const { runtime } = context
    const requested =
      params.seenEventId !== undefined ? parseBotItemEventId(params.seenEventId) : null
    if (params.seenEventId !== undefined && requested === null) {
      throw new BotItemError('invalid_argument', 'seenEventId takes an event id such as e41.')
    }
    const latest = await runtime.parts.bots.botItems.store().latestEventId(params.botId)
    const target = requested !== null ? Math.min(requested, latest) : latest
    return { seenEventId: await markItemsSeen(context, params.botId, target) }
  }
})

// Activity's read / clear / unread per item, kept on the bot so the desktop, a paired desktop and the phone
// agree; each person's own, as their seen mark is (`bots.items.owner.opened`).
const MARK = defineMethod({
  name: 'bots.items.owner.mark',
  permission: 'workspace',
  share: SHARE_BY_BOT,
  callers: { phone: 'execution-host', teammate: MEMBER_SCOPED },
  params: BotItemsOwnerMark,
  handler: async (params, context) => {
    ownerActor(context)
    const mobile = context.callerScope?.kind === 'mobile'
    const writes = mobile ? Object.entries(params.marks) : []
    if (
      mobile &&
      (params.clearedThrough !== undefined ||
        params.prune !== undefined ||
        writes.length !== 1 ||
        writes.some(
          ([, mark]) => !mark?.cleared || mark.seen !== undefined || mark.unread !== undefined
        ))
    ) {
      throw new Error('mobile_item_clear_required')
    }
    // An item this call writes is the caller's to decide: never pruned in the same call.
    const prune = (params.prune ?? []).filter((uid) => !Object.hasOwn(params.marks, uid))
    return withBotItemMarkWrites(params.botId, async () => {
      const clearTo = await itemsClearToOf(context, params.botId, params.clearedThrough)
      // Mark writes of this bot run one at a time here, so its saved marks are current: only items with a mark
      // are read, and a call whose asks name none has nothing to verify.
      const saved = context.runtime.parts.bots.records.list().find((bot) => bot.id === params.botId)
      const savedMarks = saved ? itemMarksOf(context, saved) : {}
      const needRoom =
        mobile &&
        Object.keys(savedMarks).length >= BOT_ITEM_ACTIVITY_MARKS_PER_BOT &&
        writes.some(([uid]) => !Object.hasOwn(savedMarks, uid))
      const marked = needRoom
        ? Object.keys(savedMarks).filter((uid) => !Object.hasOwn(params.marks, uid))
        : prune.filter((uid) => Object.hasOwn(savedMarks, uid))
      const host = context.runtime.parts.bots.botItems
      const verify = mobile ? [...marked, ...writes.map(([uid]) => uid)] : marked
      const read =
        verify.length > 0
          ? await readBotItemMarkFacts(
              host,
              params.botId,
              verify,
              undefined,
              mobile ? 'mobile' : 'prune'
            )
          : null
      let verified = marked.length === 0
      const bot = await context.runtime.parts.bots.records.update(params.botId, (current) => {
        // Checked at the write: an item written while this waited (unsnoozed, back in Needs you) may no longer be
        // as read. Snoozes are told by the clock now.
        const facts = currentBotItemMarkFacts(read, host)
        for (const [uid, mark] of writes) {
          const item = facts?.get(uid)
          if (
            !item ||
            item.status !== 'needs_you' ||
            !mark?.cleared ||
            mark.cleared > item.othersLastEventId
          ) {
            throw new Error('mobile_item_clear_unverified')
          }
        }
        verified ||= facts !== null
        // Pruned before the merge, so past the cap a mark that no longer decides anything makes room, not an
        // older one that still does. The call's own writes are never pruned, so nothing else changes.
        const stored = itemMarksOf(context, current)
        const pruned = facts
          ? prunedBotItemActivityMarks(stored, marked, facts, Date.now())
          : stored
        // A phone clear cannot retire reads that an open desktop still needs with its older cursor.
        const cursor = mobile ? 0 : itemsSeenOf(context, current)
        const marks = mergeBotItemActivityMarks(pruned, params.marks, cursor)
        if (mobile && Object.keys(pruned).some((uid) => !Object.hasOwn(marks, uid))) {
          throw new Error('mobile_item_mark_limit')
        }
        return itemMarksChange(context, current, marks, clearTo)
      })
      // The edits landed either way; an unverified prune is left for the device to ask again.
      return {
        marks: itemMarksOf(context, bot),
        ...(params.clearedThrough !== undefined
          ? ({
              clearedThrough: botItemEventId(itemsClearedOf(context, bot))
            } satisfies MarkAdds<'clearedThrough'>)
          : {}),
        ...(verified ? {} : ({ pruneUnverified: true } satisfies MarkAdds<'pruneUnverified'>))
      }
    })
  }
})

export const BOT_ITEMS_OWNER_METHODS = [
  LIST,
  SHOW,
  BOT_ITEM_OWNER_COMMENT_METHOD,
  STATUS,
  SNOOZE,
  RELEASE_CLEANUP_HOLD,
  OPENED,
  MARK
]
