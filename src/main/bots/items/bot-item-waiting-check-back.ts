// Note-only Waiting items past 3 days with nothing set to wake the bot: one Orca check-back
// comment per Waiting episode, batched per bot per throttle window, driven on the automation
// minute tick at most once per 15 minutes and sleeping in memory whenever nothing is due.
import type { Bot } from '#shared/bot-types'
import { botWaitingCheckBackThrottleMs } from '#shared/bots/settings/bot-system-wake-policy'
import type { BotItemAutomations } from './bot-items-link-join'
import type { BotItemsRemote } from './bot-items-ops'
import type { BotItemRecord } from './bot-items-schema'

/** Orca's one-time check-back on a note-only Waiting item after 3 days. */
export const BOT_ITEM_WAITING_CHECK_BACK_WHY = 'check_back'
/** Orca's own wait: every worker on the item stopped on its agent's usage limit. */
export const BOT_ITEM_USAGE_LIMIT_WAIT = 'usage-limit'
export const BOT_ITEM_WAITING_CHECK_BACK_MS = 3 * 24 * 60 * 60 * 1000

const WAITING_CHECK_BACK_TICK_MS = 15 * 60 * 1000

export type BotItemWaitingCheckBackDeps = {
  bots: () => readonly Pick<Bot, 'id' | 'paused' | 'systemWakeThrottle'>[]
  automations: BotItemAutomations
  existingStore: () => Promise<Pick<
    BotItemsRemote,
    'itemsLinking' | 'nextWaitingCheckBackAt' | 'waitingCheckBacks'
  > | null>
  changed: (items: readonly Pick<BotItemRecord, 'uid' | 'ownerBotId'>[]) => void
  sendOwedMail: () => Promise<void>
}

/** Throttled in-memory driver for note-only Waiting check-backs: sleeps in memory until the next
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
    const activeBots = this.deps.bots().filter((bot) => !bot.paused)
    if (activeBots.length === 0) {
      return
    }
    const activeBotIds = activeBots.map((bot) => bot.id)
    const throttleMsByBot = Object.fromEntries(
      activeBots.map((bot) => [bot.id, botWaitingCheckBackThrottleMs(bot.systemWakeThrottle)])
    )
    const activeAutomationIds = this.deps
      .automations()
      .filter((entry) => entry.enabled)
      .map((entry) => entry.id)
    const botsKey = activeBots
      .map((bot) => `${bot.id}:${throttleMsByBot[bot.id]}`)
      .toSorted()
      .join(',')
    const inputsKey = `${botsKey}|${activeAutomationIds.toSorted().join(',')}`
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
      const nextAt = await store.nextWaitingCheckBackAt(activeBotIds, skipUids, throttleMsByBot)
      if (nextAt === null || nextAt > now) {
        if (this.generation === gen) {
          this.nextCheckAt = nextAt ?? Number.POSITIVE_INFINITY
        }
        return
      }
      const changed = await store.waitingCheckBacks(now, activeBotIds, skipUids, throttleMsByBot)
      if (changed.length > 0) {
        this.deps.changed(changed)
        await this.deps.sendOwedMail()
      }
      const afterGen = this.generation
      const nextAfter = await store.nextWaitingCheckBackAt(activeBotIds, skipUids, throttleMsByBot)
      if (this.generation === afterGen) {
        this.nextCheckAt = nextAfter ?? Number.POSITIVE_INFINITY
      }
    } finally {
      this.running = false
    }
  }
}
