// Check back once on a note-only wait or a quiet question, using the existing minute tick.
import { botItemStaleDays } from '#shared/bots/bot-item-groups'
import type { Bot } from '#shared/bot-types'
import type { BotItemAutomations } from './bot-items-link-join'
import type { BotItemsRemote } from './bot-items-ops'
import type { BotItemRecord } from './bot-items-schema'

/** Active bots and their quiet window in days. Null disables only question reminders. */
export type QuestionStaleDays = Readonly<Record<string, number | null>>

export const BOT_ITEM_WAITING_CHECK_BACK_WHY = 'check_back'
export const BOT_ITEM_WAITING_CHECK_BACK_MS = 3 * 24 * 60 * 60 * 1000

const WAITING_CHECK_BACK_TICK_MS = 15 * 60 * 1000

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

  private inputs() {
    const bots = this.deps.bots().filter((bot) => !bot.paused)
    if (bots.length === 0) {
      return null
    }
    const days = Object.fromEntries(bots.map((bot) => [bot.id, botItemStaleDays(bot.itemsStale)]))
    const activeAutomationIds = this.deps
      .automations()
      .filter((entry) => entry.enabled)
      .map((entry) => entry.id)
    return {
      activeAutomationIds,
      days,
      inputsKey: JSON.stringify([days, activeAutomationIds.toSorted()])
    }
  }

  async tick(now: number): Promise<void> {
    if (this.running) {
      return
    }
    const inputs = this.inputs()
    if (!inputs) {
      return
    }
    const { activeAutomationIds, days, inputsKey } = inputs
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
      const nextAt = await store.nextWaitingCheckBackAt(days, skipUids)
      if (nextAt === null || nextAt > now) {
        if (this.generation === gen) {
          this.nextCheckAt = nextAt ?? Number.POSITIVE_INFINITY
        }
        return
      }
      // The bot may have been paused or its stale window disabled while the store was opening.
      if (gen !== this.generation || this.inputs()?.inputsKey !== inputsKey) {
        return
      }
      const changed = await store.waitingCheckBacks(now, days, skipUids)
      if (changed.length > 0) {
        this.deps.changed(changed)
        await this.deps.sendOwedMail()
      }
      const afterGen = this.generation
      const nextAfter = await store.nextWaitingCheckBackAt(days, skipUids)
      if (this.generation === afterGen) {
        this.nextCheckAt = nextAfter ?? Number.POSITIVE_INFINITY
      }
    } finally {
      this.running = false
    }
  }
}
