// Periodic and refill-triggered refresh for already-acked open Slack question cards.
import type {
  ConnectorItemAskContent,
  ConnectorItemAskSyncRequest,
  ConnectorItemAskTerminalReason
} from '#shared/connectors/connector-item-ask-contract'
import { formatBotItemNumber } from '#shared/bots/items/bot-items'
import {
  sanitizeSlackItemAskPayload,
  type SlackItemAskSanitizeResult
} from '../../connector-cloud/connector-slack-text'
import { botItemLinkMatchesOrigin } from './bot-item-answer-format'
import { slackQuestionCardsOffered } from './bot-item-question-origin-card'
import {
  botWantsNoCards,
  type DrainPassCtx,
  type DrainRuntime,
  type SlackDrainLiveLink
} from './bot-item-slack-drain-confirm'
import type { BotItemSlackIntentRecord } from './bot-item-slack-origin'
import type { BotItemsRemote } from './bot-items-ops'
import type { BotItemEventRecord, BotItemRecord } from './bot-items-schema'

export const SLACK_ITEM_ASK_REFRESH_INTERVAL_MS = 20 * 60_000

type Intent = BotItemSlackIntentRecord

export const baseReq = (i: Intent) => ({
  v: 1 as const,
  botId: i.botId,
  itemUid: i.itemUid,
  cycle: i.cycle,
  revision: i.revision,
  conversation: { source: 'slack' as const, externalId: i.externalId }
})

export const openSyncRequest = (
  i: Intent,
  itemNumber: number,
  title: string,
  content: ConnectorItemAskContent,
  refresh?: true
): Extract<ConnectorItemAskSyncRequest, { state: 'open' }> => ({
  ...baseReq(i),
  state: 'open',
  askEventId: i.desiredEvent,
  itemNumber,
  title,
  content,
  ...(refresh ? { refresh: true as const } : {})
})

const isValidOpenItem = (item: BotItemRecord, i: Intent): boolean =>
  item.status === 'needs_you' &&
  item.ownerBotId === i.botId &&
  item.chatId === i.rootChatId &&
  item.assigneeKind === null

const isValidOpenEvent = (
  ev: BotItemEventRecord | undefined,
  i: Intent
): ev is BotItemEventRecord =>
  Boolean(
    ev &&
    ev.id === i.desiredEvent &&
    ev.kind === 'commented' &&
    ev.actor.kind === 'bot' &&
    ev.actor.botId === i.botId &&
    ev.actor.chatId === i.rootChatId &&
    ev.data.suppressSlackOriginCard !== true
  )

type SlackCard =
  | {
      kind: 'card'
      item: BotItemRecord
      link: SlackDrainLiveLink
      title: string
      content: ConnectorItemAskContent
    }
  | { kind: 'none'; reason: ConnectorItemAskTerminalReason }
  | { kind: 'off'; item: BotItemRecord }
  | {
      kind: 'unclear'
      item: BotItemRecord
      why: Extract<SlackItemAskSanitizeResult, { ok: false }>['reason']
    }
  /** The assistant is paused, or its owner wants none of its questions. */
  | { kind: 'unwanted' }
  | { kind: 'unknown' }

/** What Slack gets for an open question. The one check behind telling the assistant whether a card
 *  comes, posting it and keeping it fresh. */
export async function slackCardOf(
  rt: DrainRuntime,
  store: BotItemsRemote,
  i: Intent
): Promise<SlackCard> {
  // Check synchronous bot authority before paying DB worker RPCs or link lookups.
  const bot = rt.deps.bot(i.botId)
  if (!bot) {
    return { kind: 'none', reason: 'canceled' }
  }
  if (botWantsNoCards(bot)) {
    return { kind: 'unwanted' }
  }
  const [item, link, [ev], title] = await Promise.all([
    store.get(i.itemUid),
    rt.deps.linkOfChat(i.botId, i.rootChatId),
    store.events(i.itemUid, i.desiredEvent - 1, 1),
    // As it was asked, so an open card and a closed one keep the same words.
    store.titleWhen(i.itemUid, i.desiredEvent)
  ])
  if (!item) {
    return { kind: 'none', reason: 'canceled' }
  }
  if (link === 'unavailable') {
    return { kind: 'unknown' }
  }
  const badItem = !isValidOpenItem(item, i)
  if (!link || badItem || !botItemLinkMatchesOrigin(link, i) || !isValidOpenEvent(ev, i)) {
    const { status } = item
    const closed = badItem && (status === 'done' || status === 'canceled')
    return { kind: 'none', reason: closed ? status : 'moved_on' }
  }
  const features = rt.deps.cloudFeatures()
  // Before the first hello a card waits for one; one already in Slack stays.
  if (
    i.ackedRevision === 0 &&
    (rt.cardsRefused || (features && !slackQuestionCardsOffered(features)))
  ) {
    return { kind: 'off', item }
  }
  const words = {
    title: title?.trim() || `Item ${formatBotItemNumber(item.number)}`,
    questionData: ev.data
  }
  const clean = sanitizeSlackItemAskPayload(rt.deps.local?.mask(words) ?? words)
  return clean.ok
    ? { kind: 'card', item, link, title: clean.title, content: clean.content }
    : { kind: 'unclear', item, why: clean.reason }
}

async function refreshOne(ctx: DrainPassCtx, i: Intent, canContinue: () => boolean): Promise<void> {
  const { rt, store, epoch, signal } = ctx
  const card = canContinue() ? await slackCardOf(rt, store, i) : null
  if (card?.kind !== 'card' || !canContinue()) {
    return
  }
  const intents = await store.slackIntentsForItem(i.itemUid)
  if (!canContinue()) {
    return
  }
  const cur = intents.find((r) => r.cycle === i.cycle)
  if (
    !cur ||
    cur.state !== 'open' ||
    cur.revision !== i.revision ||
    cur.desiredEvent !== i.desiredEvent ||
    cur.ackedRevision < cur.revision
  ) {
    return
  }
  const res = await rt.deps.sync(
    openSyncRequest(i, card.item.number, card.title, card.content, true),
    signal,
    i
  )
  if (rt.stale(epoch, signal)) {
    return
  }
  if (!res.ok) {
    if (res.status !== 401) {
      rt.warn(res.error ?? `refresh failed (${res.status ?? 'network'})`)
    }
  } else if (res.value.status === 'failed') {
    rt.warn(res.value.error ?? 'refresh failed')
  }
}

/** Re-sends already-acked open cards with `refresh: true` while the host stays online. */
export async function runRefreshPass(
  rt: DrainRuntime,
  epoch: number,
  signal: AbortSignal,
  canRefresh: () => boolean
): Promise<void> {
  const accountId = rt.deps.accountId()
  if (!accountId) {
    return
  }
  const canContinue = () =>
    !rt.stale(epoch, signal) &&
    rt.deps.accountId() === accountId &&
    rt.deps.hasActiveHello?.() !== false &&
    canRefresh()
  const [store, hostId] = await Promise.all([rt.deps.existingStore(), rt.deps.hostId()])
  if (!store || !hostId || !canContinue()) {
    return
  }
  const ctx: DrainPassCtx = { rt, store, accountId, epoch, signal }
  for (let afterUid = '', afterCycle = 0; canContinue();) {
    const page = await store.slackIntentsOpen(200, afterUid, afterCycle)
    if (page.length === 0 || !canContinue()) {
      break
    }
    const queue = page.filter(
      (i) => i.accountId === accountId && i.hostId === hostId && i.ackedRevision >= i.revision
    )
    let cursor = 0
    const count = Math.min(Math.max(1, rt.deps.maxConcurrency ?? 4), queue.length)
    await Promise.all(
      Array.from({ length: count }, async () => {
        while (cursor < queue.length && canContinue()) {
          try {
            await refreshOne(ctx, queue[cursor++]!, canContinue)
          } catch (error) {
            if (!rt.stale(epoch, signal)) {
              rt.warn(error)
            }
          }
        }
      })
    )
    if (page.length < 200 || !canContinue()) {
      break
    }
    ;({ itemUid: afterUid, cycle: afterCycle } = page.at(-1)!)
  }
}
