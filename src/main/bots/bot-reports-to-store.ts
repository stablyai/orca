// Reporting lines as the bot store keeps them. Each call runs inside the controller's queue, beside the
// write that caused it, so a check and its save see the same bots.
import {
  type BotReportsToChange,
  planBotReportsAfterDelete,
  planBotReportsTo
} from '../../shared/bots/bot-reporting-line'
import type { BotRosterRef } from '../../shared/bot-roster'
import type { BotHostUpdates } from '../../shared/rpc-contract/bots-params'
import type { BotReportsMoved, BotStore } from './bot-controller-store'

type ReportsToStore = Pick<BotStore, 'getBots' | 'saveBot'>

/** `updates` with its manager resolved against the saved bots, and the bot's own reports that follow
 *  it there. Null when it asks only for the line the bot already has and no report would move: there
 *  is nothing to save, and saving anyway would cancel a pending open of the bot's chat. Throws
 *  bot_reports_to_cycle or bot_reports_to_unknown, saving nothing. */
export function resolveBotReportsTo(
  store: ReportsToStore,
  botId: string,
  updates: BotHostUpdates
): { updates: BotHostUpdates; moved: BotReportsToChange[] } | null {
  if (updates.reportsTo === undefined) {
    return { updates, moved: [] }
  }
  const bots = store.getBots()
  const plan = planBotReportsTo(bots, botId, updates.reportsTo)
  if (!plan.ok) {
    throw new Error(plan.code)
  }
  const asksOnlyForLine = Object.entries(updates).every(
    ([field, value]) => field === 'reportsTo' || value === undefined
  )
  const stored = bots.find((bot) => bot.id === botId)
  if (asksOnlyForLine && plan.moved.length === 0 && stored?.reportsTo === plan.reportsTo) {
    return null
  }
  return { updates: { ...updates, reportsTo: plan.reportsTo ?? null }, moved: plan.moved }
}

/** `saved` hears the bots this really saved, so a caller reports those and not a plan of its own. */
export function saveBotReportsTo(
  store: ReportsToStore,
  changes: readonly BotReportsToChange[],
  saved?: BotReportsMoved
): void {
  const bots = store.getBots()
  const moved: BotRosterRef[] = []
  for (const change of changes) {
    const bot = bots.find((entry) => entry.id === change.id)
    if (bot) {
      const { reportsTo: _previous, ...rest } = bot
      const reportsTo = change.reportsTo ? { reportsTo: change.reportsTo } : {}
      store.saveBot({ ...rest, ...reportsTo, updatedAt: Date.now() })
      moved.push({ id: bot.id, name: bot.name })
    }
  }
  saved?.(moved)
}

/** A bot about to be deleted hands its reports to its own manager, so none is left pointing at it. */
export function moveBotReportsUp(store: ReportsToStore, deletedBotId: string): void {
  saveBotReportsTo(store, planBotReportsAfterDelete(store.getBots(), deletedBotId))
}
