// The owner's panel's list reads: every open item, and rows where a teammate's item names them, as their chats do.
import {
  BOT_ITEM_LIMITS,
  BOT_ITEM_OPEN_STATUSES,
  BOT_ITEM_STATUSES,
  botItemEventId,
  type BotItem,
  type BotItemStatus
} from '#shared/bots/items/bot-items'
import type { BotItemsListRead } from '#shared/bots/items/bot-item-schema'
import { botChatPerson } from '#shared/bots/chats/bot-chat-people'
import type { BotItemsOwnerListParams } from '#shared/rpc-contract/bots-items-params'
import { botItemListScope, botItemsOfPeople } from '../../../../../bots/items/bot-item-access'
import type { BotItemRecord } from '../../../../../bots/items/bot-items-schema'
import type { BotItemListQuery } from '../../../../../bots/items/bot-items-reads'
import type { BotItemsRemote } from '../../../../../bots/items/bot-items-ops'
import type { ReadLinkedWorkersOptions } from '../../../../../bots/items/bot-items-link-join'
import type { RpcContext } from '../../../core'
import { itemsAccess } from './items-caller'
import { itemsSeenOf, itemsViewerOf, ownerActor } from './owner-person'
import { botItemCountsForClient, botItemsForClient } from './waiting-compat'
import { parseCursor } from './write-support'

/** Each row as the panel shows it: a teammates' item names them. */
export async function ownerViews(
  context: RpcContext,
  botId: string,
  records: readonly BotItemRecord[],
  summary: boolean | undefined,
  includeLinks = true,
  onWorkersDeadlineExpired?: ReadLinkedWorkersOptions['onDeadlineExpired']
): Promise<BotItem[]> {
  context.signal?.throwIfAborted()
  const includeDescriptionSnippet =
    summary === true && includeLinks && context.clientKind !== 'mobile'
  const workerOptions: ReadLinkedWorkersOptions | undefined =
    summary === true && includeLinks
      ? {
          ownerList: true,
          includeReportBody: false,
          ...(context.signal ? { signal: context.signal } : {}),
          ...(onWorkersDeadlineExpired ? { onDeadlineExpired: onWorkersDeadlineExpired } : {})
        }
      : context.signal
        ? { signal: context.signal }
        : undefined
  const views = await context.runtime.botItems.views(
    records,
    summary,
    false,
    itemsViewerOf(context),
    includeLinks,
    includeDescriptionSnippet,
    workerOptions
  )
  const bot = context.runtime.bots.list().find((entry) => entry.id === botId)
  return views.map((view, index) => {
    const accounts = records[index]?.actsForAccounts
    return accounts?.length && bot
      ? { ...view, people: accounts.map((account) => botChatPerson(bot, account)) }
      : view
  })
}

/** Every open item of the bot (or its chats, or one person's), however many, read a page at a time. */
export async function allOpenItems(
  store: BotItemsRemote,
  botId: string,
  chat: Pick<BotItemListQuery, 'chatIds' | 'viaHandoff' | 'actsForAccounts'>,
  statuses: readonly BotItemStatus[] = BOT_ITEM_OPEN_STATUSES,
  signal?: AbortSignal
): Promise<BotItemRecord[]> {
  const open: BotItemRecord[] = []
  let cursor: { at: number; number: number } | undefined
  for (;;) {
    signal?.throwIfAborted()
    const page = await store.list({
      botId,
      ...chat,
      statuses,
      skipCounts: true,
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

export async function listOwnerItems(
  params: BotItemsOwnerListParams,
  context: RpcContext
): Promise<BotItemsListRead> {
  ownerActor(context)
  context.signal?.throwIfAborted()
  const { botItems } = context.runtime
  const store = botItems.store()
  // An older client names one chat; a group's panel names its rooms' member sessions.
  const chatIds = params.chatIds ?? (params.chatId !== undefined ? [params.chatId] : undefined)
  // A picked person's items, else the caller's default (a teammate's own) or everyone's when asked:
  // the same scope the items commands list.
  const scope =
    params.person === undefined
      ? botItemListScope(itemsAccess(context), params.everyone === true)
      : botItemListScope(botItemsOfPeople(params.person === null ? null : [params.person]))
  const chat = { ...(chatIds ? { chatIds, viaHandoff: true } : {}), ...scope }
  // Read after the rows, so a mark another device moved meanwhile is the one sent.
  const seenEventId = (): string =>
    botItemEventId(
      itemsSeenOf(
        context,
        context.runtime.bots.list().find((bot) => bot.id === params.botId)
      )
    )
  let timeout: Pick<
    BotItemsListRead,
    'workersTimedOut' | 'unresolvedWorkerRefs' | 'unresolvedPrRefs'
  > = {}
  const expired: NonNullable<ReadLinkedWorkersOptions['onDeadlineExpired']> = (refs) => {
    timeout = { workersTimedOut: true, ...refs }
  }
  if (params.uids) {
    // What a notice named: those items (an absent one is deleted or out of scope), with the counts.
    const named = await store.list({
      botId: params.botId,
      ...chat,
      statuses: params.needsYouOnly ? ['needs_you'] : BOT_ITEM_STATUSES,
      ...(params.needsYouOnly ? { skipCounts: true } : {}),
      uids: params.uids,
      limit: params.uids.length
    })
    const views = await ownerViews(
      context,
      params.botId,
      named.items,
      params.summary,
      !params.needsYouOnly,
      expired
    )
    return {
      items: botItemsForClient(
        params.needsYouOnly ? views.filter((item) => item.status === 'needs_you') : views,
        context
      ),
      counts: params.needsYouOnly ? {} : botItemCountsForClient(named.counts, context),
      seenEventId: seenEventId(),
      ...timeout
    }
  }
  if (params.needsYouOnly) {
    const needsYou = await allOpenItems(store, params.botId, chat, ['needs_you'], context.signal)
    const views = await ownerViews(context, params.botId, needsYou, params.summary, false)
    return {
      items: botItemsForClient(
        views.filter((item) => item.status === 'needs_you'),
        context
      ),
      counts: {},
      seenEventId: seenEventId()
    }
  }
  // Every open item, then closed ones a page at a time; a Closed page asked alone skips the open.
  const closedCursor = parseCursor(params.closedCursor)
  const open =
    closedCursor && params.closedOnly
      ? []
      : await allOpenItems(store, params.botId, chat, BOT_ITEM_OPEN_STATUSES, context.signal)
  context.signal?.throwIfAborted()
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
  const views = await ownerViews(
    context,
    params.botId,
    [...stillOpen, ...closedRows],
    params.summary,
    true,
    expired
  )
  return {
    items: botItemsForClient(views, context),
    counts: botItemCountsForClient(closed.counts, context),
    seenEventId: seenEventId(),
    ...(closed.items.length > pageSize && lastClosed
      ? { nextClosedCursor: `${lastClosed.lastActivityAt}:${lastClosed.number}` }
      : {}),
    ...timeout
  }
}
