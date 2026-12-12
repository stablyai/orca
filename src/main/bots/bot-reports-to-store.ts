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
 *  it there, or that a cleared line files directly under it. `updates` is null when it asks for its
 *  line and nothing else: the general update, which also reconciles the bot's home and stamps link
 *  owners, must not run for it, since any other change would cancel a pending open of its chat.
 *  `own` is then the bot's pointer when it changes, absent when it has that line already. Throws
 *  bot_reports_to_cycle or bot_reports_to_unknown, saving nothing. */
function resolveBotReportsTo(
  store: ReportsToStore,
  botId: string,
  updates: BotHostUpdates
): { updates: BotHostUpdates | null; own?: BotReportsToChange; moved: BotReportsToChange[] } {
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
  if (asksOnlyForLine) {
    const same = bots.find((bot) => bot.id === botId)?.reportsTo === plan.reportsTo
    const own = same ? {} : { own: { id: botId, reportsTo: plan.reportsTo } }
    return { updates: null, ...own, moved: plan.moved }
  }
  return { updates: { ...updates, reportsTo: plan.reportsTo ?? null }, moved: plan.moved }
}

/** `saved` hears the bots this really saved, so a caller reports those and not a plan of its own.
 *  True when it saved any. */
export function saveBotReportsTo(
  store: ReportsToStore,
  changes: readonly BotReportsToChange[],
  saved?: BotReportsMoved
): boolean {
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
  return moved.length > 0
}

/** `resolveBotReportsTo` for the general update, or null for an update that asks only for its line.
 *  That one is saved here, as pointers alone: the bot's own when its line changes, and those of
 *  reports that move. Its home, picture and link owners are left as stored. */
export function settleBotReportsTo(
  deps: { notifyBotsWritten: (catalogChanged: boolean) => void },
  store: ReportsToStore,
  botId: string,
  updates: BotHostUpdates,
  saved?: BotReportsMoved
): { updates: BotHostUpdates; moved: BotReportsToChange[] } | null {
  const plan = resolveBotReportsTo(store, botId, updates)
  if (plan.updates) {
    return { updates: plan.updates, moved: plan.moved }
  }
  const own = plan.own ? saveBotReportsTo(store, [plan.own]) : false
  if (saveBotReportsTo(store, plan.moved, saved) || own) {
    deps.notifyBotsWritten(false)
  }
  return null
}

/** A bot about to be deleted hands its reports to its own manager, so none is left pointing at it. */
export function moveBotReportsUp(store: ReportsToStore, deletedBotId: string): void {
  saveBotReportsTo(store, planBotReportsAfterDelete(store.getBots(), deletedBotId))
}
