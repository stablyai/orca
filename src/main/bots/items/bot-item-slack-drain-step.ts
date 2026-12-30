// Single-intent open and terminal sync execution for BotItemSlackDrain.
import * as ask from '#shared/connector-item-ask-contract'
import { CONNECTOR_ITEM_ASK_CARD_FEATURE } from '#shared/connector-cloud-features'
import type { ConnectorFailure } from '../../connector-cloud/connector-cloud-request'
import { slackAnswerGiven } from './bot-item-answer-format'
import { slackQuestionCardsOffered } from './bot-item-question-origin-card'
import {
  botWantsNoCards,
  cancelConfirm,
  cycleKey,
  noteOnce,
  openTarget,
  revKey,
  scheduleConfirm,
  setBounded,
  type DrainPassCtx,
  type DrainRuntime
} from './bot-item-slack-drain-confirm'
import * as dr from './bot-item-slack-drain-refresh'
import type { BotItemSlackIntentRecord } from './bot-item-slack-origin'
import * as bo from '../../telemetry/bot-outcomes'

const RETRY_MS = [1_000, 2_000, 4_000, 8_000, 15_000, 30_000] as const
/** The cloud's word for a new card it won't post while they are switched off. */
const CARDS_OFF = 'cards_off'
const PERMANENT_HTTP = new Set([400, 403, 404, 413, 422])
type Intent = BotItemSlackIntentRecord

const recordRetry = (rt: DrainRuntime, rKey: string, after: number | null, exhaust = false) => {
  const d = rt.deps.retryDelaysMs ?? RETRY_MS
  const n = exhaust ? d.length + 1 : (rt.retries.get(rKey)?.attempts ?? 0) + 1
  const done = n > d.length
  const nextAt = done ? Infinity : rt.now() + Math.max(d[n - 1]!, after ?? 0)
  setBounded(rt.retries, rKey, { attempts: done ? d.length : n, nextAt, exhausted: done })
  return done
}
/** False when a newer question took its place meanwhile. */
const takeBack = async (c: DrainPassCtx, i: Intent, r: ask.ConnectorItemAskTerminalReason) => {
  c.rt.retries.delete(revKey(i.itemUid, i.cycle, i.revision))
  const retired = await c.store.retireSlackIntents(openTarget(i), r, c.rt.now())
  c.rt.requestRerun()
  return retired > 0
}
const retire = async (...args: Parameters<typeof takeBack>) => (await takeBack(...args), false)

/** Given up for good, so switching cards on again later never asks an old question a second time. */
async function cardsOff(ctx: DrainPassCtx, i: Intent, num: number): Promise<boolean> {
  const retired = await takeBack(ctx, i, 'continue_in_orca')
  if (retired) {
    await noteOnce(ctx.rt, i, num, 'question cards are switched off for now')
  }
  return retired
}

async function sendFailed(
  ctx: DrainPassCtx,
  i: Intent,
  req: ask.ConnectorItemAskSyncRequest,
  res: ConnectorFailure,
  num?: number
): Promise<boolean> {
  const { rt, store } = ctx
  const rKey = revKey(i.itemUid, i.cycle, i.revision)
  if (res.status === 401) {
    rt.retries.delete(rKey)
    ctx.postPass?.failIf(req.state === 'open', rKey, 'unauthorized')
    return false
  }
  const perm = res.status !== null && PERMANENT_HTTP.has(res.status)
  const done = recordRetry(rt, rKey, res.retryAfterMs, perm)
  if (done && num !== undefined) {
    await noteOnce(
      rt,
      i,
      num,
      perm
        ? (res.error ?? `${rt.deps.local?.name ?? 'Slack'} refused it`)
        : `${rt.deps.local?.name ?? 'Orca Cloud'} couldn't post it`
    )
  }
  const r = bo.slackPostFailureReasonForHttpStatus(res.status)
  ctx.postPass?.failIf(done && req.state === 'open', rKey, r)
  // A local card that can't be closed is given up, so the item's next question still goes out.
  if (done && rt.deps.local && req.state === 'terminal') {
    return await store.ackSlackIntent(i.itemUid, i.cycle, i.revision)
  }
  return false
}

async function sendAndSettle(
  ctx: DrainPassCtx,
  i: Intent,
  req: ask.ConnectorItemAskSyncRequest,
  num?: number
) {
  const { rt, store, accountId, epoch, signal } = ctx
  const [cKey, rKey] = [cycleKey(i.itemUid, i.cycle), revKey(i.itemUid, i.cycle, i.revision)]
  if (rt.stale(epoch, signal) || rt.deps.accountId() !== accountId) {
    return false
  }
  const res = await rt.deps.sync(req, signal, i)
  if (rt.stale(epoch, signal)) {
    return false
  }
  if (!res.ok) {
    return await sendFailed(ctx, i, req, res, num)
  }
  const { status, receiptId, error } = res.value
  const openOk = req.state === 'open' && (status === 'posted' || status === 'queued')
  if (error === CARDS_OFF && num !== undefined) {
    if (!rt.cardsRefused && slackQuestionCardsOffered(rt.deps.cloudFeatures() ?? new Set())) {
      rt.cardsRefused = true
      rt.deps.refreshCloudFeatures?.()
    }
    if (await cardsOff(ctx, i, num)) {
      // Refused, so there is no card to close.
      await store.ackSlackIntent(i.itemUid, i.cycle, i.revision + 1)
    }
    return false
  }
  if (status !== 'retired' && status !== 'stale' && !openOk) {
    const done = recordRetry(rt, rKey, null)
    if (done && num !== undefined) {
      await noteOnce(rt, i, num, error ?? "Orca Cloud couldn't post it")
    }
    const cause = status === 'active_cycle_conflict' ? 'active_cycle_conflict' : 'delivery_failed'
    ctx.postPass?.failIf(done && req.state === 'open', rKey, cause)
    return false
  }
  const acked = await store.ackSlackIntent(i.itemUid, i.cycle, i.revision)
  rt.retries.delete(rKey)
  if (!acked) {
    rt.requestRerun()
    return false
  }
  if (!openOk) {
    return (rt.receipts.delete(cKey), cancelConfirm(rt, cKey), true)
  }
  // Silenced while the post was on its way: nothing later would close it.
  if (botWantsNoCards(rt.deps.bot(i.botId))) {
    return await retire(ctx, i, 'continue_in_orca')
  }
  if (receiptId) {
    setBounded(rt.receipts, cKey, receiptId)
  }
  if (status === 'queued') {
    return (scheduleConfirm({ rt, accountId, epoch }, i, num!, req, 0), true)
  }
  return (cancelConfirm(rt, cKey), ctx.postPass?.notePosted(rKey), true)
}

/** Sends terminal retirement using original cycle and bound externalId, with its number when available. No title:
 *  the card keeps its own, as a later one may come from a private chat. */
export async function executeTerminalIntent(ctx: DrainPassCtx, i: Intent): Promise<boolean> {
  // A cloud without cards has no address for this, and nothing of it is in Slack.
  if (i.ackedRevision === 0 && !ctx.rt.deps.cloudFeatures()?.has(CONNECTOR_ITEM_ASK_CARD_FEATURE)) {
    return false
  }
  const cKey = cycleKey(i.itemUid, i.cycle)
  cancelConfirm(ctx.rt, cKey)
  ctx.rt.receipts.delete(cKey)
  const item = await ctx.store.get(i.itemUid)
  const answer = i.terminalReason === 'answered' ? await slackAnswerGiven(ctx.store, i) : null
  if (ctx.rt.stale(ctx.epoch, ctx.signal)) {
    return false
  }
  const itemNumber =
    item &&
    Number.isInteger(item.number) &&
    item.number >= 1 &&
    item.number <= ask.CONNECTOR_ITEM_ASK_LIMITS.maxItemNumber
      ? item.number
      : undefined
  return await sendAndSettle(ctx, i, {
    ...dr.baseReq(i),
    state: 'terminal',
    reason: i.terminalReason ?? 'moved_on',
    ...(itemNumber !== undefined ? { itemNumber } : {}),
    ...(answer ? { answer } : {})
  })
}

export async function executeOpenIntent(ctx: DrainPassCtx, i: Intent): Promise<boolean> {
  const { rt, store, epoch, signal } = ctx
  const rKey = revKey(i.itemUid, i.cycle, i.revision)
  const card = await dr.slackCardOf(rt, store, i)
  if (rt.stale(epoch, signal)) {
    return false
  }
  if (card.kind === 'none') {
    return await retire(ctx, i, card.reason)
  }
  if (card.kind === 'unknown' || (card.kind === 'unwanted' && i.ackedRevision === 0)) {
    rt.retries.delete(rKey)
    return false
  }
  if (card.kind === 'unwanted') {
    return await retire(ctx, i, 'moved_on')
  }
  if (card.kind === 'off') {
    return (await cardsOff(ctx, i, card.item.number), false)
  }
  if (card.kind === 'unclear') {
    const { why } = card
    const col = why === 'indistinguishable_options' || why === 'indistinguishable_prompts'
    if (col) {
      await noteOnce(
        rt,
        i,
        card.item.number,
        'redacting local paths made choices indistinguishable — answer it in Orca'
      )
    }
    ctx.postPass?.failIf(true, rKey, why)
    if (i.ackedRevision > 0) {
      return await retire(ctx, i, col ? 'continue_in_orca' : 'moved_on')
    }
    return (
      await store.ackSlackIntent(i.itemUid, i.cycle, i.revision), rt.retries.delete(rKey), false
    )
  }
  if (rt.deps.replyPending) {
    const gen = rt.settleGen
    let pending: boolean
    try {
      pending = await rt.deps.replyPending(card.link)
    } catch {
      const done = !rt.stale(epoch, signal) && recordRetry(rt, rKey, null)
      ctx.postPass?.failIf(done, rKey, 'reply_check_failed')
      return false
    }
    if (rt.stale(epoch, signal)) {
      return false
    }
    if (pending) {
      if (gen !== rt.settleGen) {
        rt.requestRerun()
      } else {
        rt.deferred.add(i.externalId)
      }
      rt.retries.delete(rKey)
      return false
    }
  }
  return await sendAndSettle(
    ctx,
    i,
    dr.openSyncRequest(i, card.item.number, card.title, card.content),
    card.item.number
  )
}

/** Paginates dirty intents for one host/account and executes them with bounded item concurrency. */
export const drainDirtyPages = (ctx: DrainPassCtx, hostId: string, active: Set<string>) => {
  const { rt, accountId, epoch, signal } = ctx
  let acctOk = true
  const ok = () =>
    acctOk &&
    !rt.stale(epoch, signal) &&
    (!rt.deps.knownAccountId || rt.deps.knownAccountId() === accountId)
  const run = (postPass?: DrainPassCtx['postPass']) =>
    drainLoop({ ...ctx, postPass }, hostId, active, () => (acctOk = false))
  return rt.deps.local ? run() : bo.runSlackQuestionCardPostPass(ok, run)
}

async function drainLoop(ctx: DrainPassCtx, hostId: string, active: Set<string>, off: () => void) {
  const { rt, store, accountId, epoch, signal } = ctx
  const seen = new Set<string>()
  const openExternalIds = new Set<string>()
  for (let afterUid = '', afterCycle = 0; ;) {
    const page = await store.slackIntentsDirtyPage(accountId, hostId, afterUid, afterCycle, 100)
    if (page.length === 0 || rt.stale(epoch, signal)) {
      break
    }
    const byItem = new Map<string, Intent[]>()
    for (const r of page) {
      seen.add(revKey(r.itemUid, r.cycle, r.revision))
      if (r.state === 'open') {
        openExternalIds.add(r.externalId)
      }
      const list = byItem.get(r.itemUid) ?? []
      list.push(r)
      byItem.set(r.itemUid, list)
    }
    const queue = [...byItem.entries()].filter(([uid]) => !active.has(uid))
    let cursor = 0
    const count = Math.min(Math.max(1, rt.deps.maxConcurrency ?? 4), queue.length)
    await Promise.all(
      Array.from({ length: count }, async () => {
        while (cursor < queue.length && !rt.stale(epoch, signal)) {
          const [uid, intents] = queue[cursor++]!
          if (active.has(uid)) {
            continue
          }
          active.add(uid)
          try {
            for (const i of intents) {
              if (rt.stale(epoch, signal) || (rt.deps.accountId() !== accountId && (off(), 1))) {
                break
              }
              const rKey = revKey(i.itemUid, i.cycle, i.revision)
              const prefix = `${cycleKey(i.itemUid, i.cycle)}:`
              for (const k of rt.retries.keys()) {
                if (k.startsWith(prefix) && k !== rKey) {
                  rt.retries.delete(k)
                }
              }
              if (i.state === 'open' && rt.deferred.has(i.externalId)) {
                break
              }
              const retry = rt.retries.get(rKey)
              const blocked = retry && (retry.exhausted || retry.nextAt > rt.now())
              const fn = i.state === 'terminal' ? executeTerminalIntent : executeOpenIntent
              try {
                if (blocked || !(await fn(ctx, i))) {
                  break
                }
              } catch (error) {
                if (!rt.stale(epoch, signal)) {
                  rt.warn(error)
                  const done = recordRetry(rt, rKey, null) && i.state === 'open'
                  ctx.postPass?.failIf(done, rKey, 'drain_failed')
                }
                break
              }
            }
          } finally {
            active.delete(uid)
          }
        }
      })
    )
    if (page.length < 100 || rt.stale(epoch, signal)) {
      break
    }
    ;({ itemUid: afterUid, cycle: afterCycle } = page.at(-1)!)
  }
  return { seen, openExternalIds }
}
