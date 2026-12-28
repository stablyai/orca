// Waiting and Needs you share the automation tick and one check-back per wait or question.
import { botItemStaleDays } from '#shared/bots/bot-item-groups'
import type { Bot } from '#shared/bot-types'
import type { BotItemAutomations } from './bot-items-link-join'
import type { BotItemsRemote } from './bot-items-ops'
import type { BotItemEventRecord, BotItemRecord } from './bot-items-schema'

/** Orca's one-time check-back on a note-only Waiting item after 3 days. */
export const BOT_ITEM_WAITING_CHECK_BACK_WHY = 'check_back'
export const BOT_ITEM_QUESTION_CHECK_BACK_WHY = 'question_review'
export const BOT_ITEM_WAITING_CHECK_BACK_MS = 3 * 24 * 60 * 60 * 1000

const WAITING_CHECK_BACK_TICK_MS = 15 * 60 * 1000

export function isQuestionCheckBack(
  event: BotItemEventRecord
): event is BotItemEventRecord & { data: { question: number; askedAt: number } } {
  return (
    event.kind === 'commented' &&
    event.actor.kind === 'orca' &&
    event.actor.why === BOT_ITEM_QUESTION_CHECK_BACK_WHY &&
    typeof event.data.question === 'number' &&
    typeof event.data.askedAt === 'number'
  )
}

export function isItemCheckBack(event: BotItemEventRecord): boolean {
  return (
    event.kind === 'commented' &&
    event.actor.kind === 'orca' &&
    (event.actor.why === BOT_ITEM_WAITING_CHECK_BACK_WHY || isQuestionCheckBack(event))
  )
}

export type BotItemWaitingCheckBackDeps = {
  bots: () => readonly Pick<Bot, 'id' | 'paused' | 'itemsStale'>[]
  automations: BotItemAutomations
  existingStore: () => Promise<Pick<
    BotItemsRemote,
    'itemsLinking' | 'nextWaitingCheckBackAt' | 'waitingCheckBacks'
  > | null>
  changed: (items: readonly Pick<BotItemRecord, 'uid' | 'ownerBotId'>[]) => void
  sendOwedMail: () => Promise<void>
}

/** Throttled in-memory driver for item check-backs: sleeps in memory until the next
 *  item is due or items/bots/automations change, avoiding idle DB worker restarts and no-op writes. */
export class BotItemWaitingCheckBacks {
  private lastTickAt: number | null = null
  private nextCheckAt: number | null = null
  private lastInputsKey: string | null = null
  private generation = 0
  private running = false

  constructor(private readonly deps: BotItemWaitingCheckBackDeps) {}

  noteChanged(): void {
    this.generation += 1
    this.nextCheckAt = null
  }

  reset(): void {
    this.generation += 1
    this.lastTickAt = null
    this.nextCheckAt = null
    this.lastInputsKey = null
  }

  async tick(now: number): Promise<void> {
    if (this.running) {
      return
    }
    const active = this.deps.bots().filter((bot) => !bot.paused)
    const activeBotIds = active.map((bot) => bot.id)
    const questionDays = Object.fromEntries(
      active.map((bot) => [bot.id, botItemStaleDays(bot.itemsStale)])
    )
    if (activeBotIds.length === 0) {
      return
    }
    const activeAutomationIds = this.deps
      .automations()
      .filter((entry) => entry.enabled)
      .map((entry) => entry.id)
    const inputsKey = `${JSON.stringify(questionDays)}|${activeAutomationIds.toSorted().join(',')}`
    if (inputsKey !== this.lastInputsKey) {
      this.lastInputsKey = inputsKey
      this.generation += 1
      this.nextCheckAt = null
    }
    if (this.nextCheckAt !== null && now < this.nextCheckAt) {
      return
    }
    if (this.lastTickAt !== null && now - this.lastTickAt < WAITING_CHECK_BACK_TICK_MS) {
      return
    }
    this.running = true
    this.lastTickAt = now
    const gen = this.generation
    try {
      const store = await this.deps.existingStore()
      if (!store) {
        if (this.generation === gen) {
          this.nextCheckAt = Number.POSITIVE_INFINITY
        }
        return
      }
      const skipUids =
        activeAutomationIds.length > 0
          ? await store.itemsLinking('automation', activeAutomationIds)
          : []
      const nextAt = await store.nextWaitingCheckBackAt(activeBotIds, skipUids, questionDays)
      if (nextAt === null || nextAt > now) {
        if (this.generation === gen) {
          this.nextCheckAt = nextAt ?? Number.POSITIVE_INFINITY
        }
        return
      }
      const changed = await store.waitingCheckBacks(now, activeBotIds, skipUids, questionDays)
      if (changed.length > 0) {
        this.deps.changed(changed)
      }
      // A snooze may have ended on a review already queued.
      await this.deps.sendOwedMail()
      const afterGen = this.generation
      const nextAfter = await store.nextWaitingCheckBackAt(activeBotIds, skipUids, questionDays)
      if (this.generation === afterGen) {
        this.nextCheckAt = nextAfter ?? Number.POSITIVE_INFINITY
      }
    } finally {
      this.running = false
    }
  }
}
