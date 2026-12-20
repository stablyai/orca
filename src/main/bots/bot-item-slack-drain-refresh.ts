// Periodic and refill-triggered ZDR keepalive refresh for already-acked open Slack question cards.
import { sanitizeSlackItemAskPayload } from '../connector-cloud/connector-slack-text'
import {
  runBounded,
  type DrainPassCtx,
  type DrainRuntime,
  type TimerHandle
} from './bot-item-slack-drain-confirm'
import type { BotItemSlackIntentRecord } from './bot-item-slack-origin'
import type { BotItemEventRecord, BotItemRecord } from './bot-items-schema'

export const SLACK_ITEM_ASK_REFRESH_INTERVAL_MS = 20 * 60_000

type Intent = BotItemSlackIntentRecord

export const isValidOpenItem = (item: BotItemRecord, i: Intent): boolean =>
  item.status === 'needs_you' &&
  item.ownerBotId === i.botId &&
  item.chatId === i.rootChatId &&
  item.assigneeKind === null

export const isValidOpenEvent = (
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

async function executeRefreshIntent(ctx: DrainPassCtx, i: Intent): Promise<void> {
  const { rt, store, accountId, epoch, signal } = ctx
  if (i.ackedRevision < i.revision) {
    return
  }
  const bot = rt.deps.bot(i.botId)
  if (!bot || bot.paused || bot.notifications?.needsPermission === false) {
    return
  }
  const [item, [ev]] = await Promise.all([
    store.get(i.itemUid),
    store.events(i.itemUid, i.desiredEvent - 1, 1)
  ])
  if (rt.stale(epoch, signal) || rt.deps.accountId() !== accountId) {
    return
  }
  if (!item || !isValidOpenItem(item, i) || !isValidOpenEvent(ev, i)) {
    return
  }
  const clean = sanitizeSlackItemAskPayload({ title: item.title, questionData: ev.data })
  if (!clean.ok) {
    return
  }
  const res = await rt.deps.sync(
    {
      v: 1,
      botId: i.botId,
      itemUid: i.itemUid,
      cycle: i.cycle,
      revision: i.revision,
      conversation: { source: 'slack', externalId: i.externalId },
      state: 'open',
      askEventId: i.desiredEvent,
      itemNumber: item.number,
      title: clean.title,
      content: clean.content,
      refresh: true
    },
    signal
  )
  if (rt.stale(epoch, signal)) {
    return
  }
  if (!res.ok) {
    if (res.status !== 401) {
      rt.warn(res.error ?? `refresh failed (${res.status ?? 'network'})`)
    }
    return
  }
  if (res.value.status === 'failed') {
    rt.warn(res.value.error ?? 'refresh failed')
  }
}

/** Re-sends already-acked open cards with `refresh: true` to extend or restore ZDR cloud RAM. */
export async function refreshOpenIntents(
  ctx: DrainPassCtx,
  hostId: string,
  isActive: (uid: string) => boolean
): Promise<void> {
  const { rt, store, accountId, epoch, signal } = ctx
  for (let afterUid = '', afterCycle = 0; ;) {
    const page = await store.slackIntentsOpen(200, afterUid, afterCycle)
    if (page.length === 0 || rt.stale(epoch, signal)) {
      break
    }
    const queue = page.filter(
      (i) =>
        i.accountId === accountId &&
        i.hostId === hostId &&
        i.ackedRevision >= i.revision &&
        !isActive(i.itemUid)
    )
    await runBounded(
      queue,
      rt.deps.maxConcurrency ?? 4,
      () => !rt.stale(epoch, signal) && rt.deps.accountId() === accountId,
      async (i) => {
        try {
          await executeRefreshIntent(ctx, i)
        } catch (error) {
          if (!rt.stale(epoch, signal)) {
            rt.warn(error)
          }
        }
      }
    )
    if (page.length < 200 || rt.stale(epoch, signal)) {
      break
    }
    ;({ itemUid: afterUid, cycle: afterCycle } = page.at(-1)!)
  }
}

/** Manages the 20-minute periodic keepalive timer scoped to one drain epoch. */
export class SlackCardRefreshTimer {
  private timer: TimerHandle | null = null

  constructor(private readonly rt: DrainRuntime) {}

  cancel(): void {
    this.timer?.cancel()
    this.timer = null
  }

  schedule(
    epoch: number,
    canSchedule: () => boolean,
    canRun: () => boolean,
    trigger: () => Promise<void>
  ): void {
    this.cancel()
    if (!canSchedule()) {
      return
    }
    const intervalMs = this.rt.deps.refreshIntervalMs ?? SLACK_ITEM_ASK_REFRESH_INTERVAL_MS
    this.timer = this.rt.setTimer(() => {
      this.timer = null
      if (!canRun()) {
        return
      }
      void trigger().finally(() => {
        if (!this.timer && canRun()) {
          this.schedule(epoch, canSchedule, canRun, trigger)
        }
      })
    }, intervalMs)
  }
}
