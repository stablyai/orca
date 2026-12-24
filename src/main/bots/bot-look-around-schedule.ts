// When a bot's next look is due: its Look around hours, from one interval after its first conversation.
import {
  latestAutomationOccurrenceAtOrBefore,
  nextAutomationOccurrenceAfter
} from '../../shared/automations/scheduling/automation-schedule-occurrences'
import { idFraction } from '../../shared/automations/scheduling/automation-schedule-spread'
import { startOfLocalDay } from '../../shared/automations/scheduling/automation-cron-occurrence'
import type { Bot } from '../../shared/bot-types'
import {
  botLookAround,
  lookAroundIntervalMs,
  lookAroundSchedule,
  type BotLookAround
} from '../../shared/bots/bot-look-around'
import { lastRunStartedAt, slotTaken, type BotLookState } from './bot-look-around-state'
import { usageLimitedUntil } from './bot-look-around-failures'
import { ASLEEP_RETRY_AFTER_MS } from './bot-background-run-history'

/** A look started this soon before a slot, e.g. Look now, stands in for it. */
export const LOOK_RECENT_MS = 60 * 60 * 1000

/** Look around hours fall on :00 for every bot at once; each bot starts up to this much later. */
const MAX_LOOK_SPREAD_MINUTES = 20

/** How long after each slot the bot's look starts, fixed by its id: whole minutes, as its time is shown. */
export function lookAroundSpreadMs(botId: string): number {
  return Math.floor(idFraction(botId) * MAX_LOOK_SPREAD_MINUTES) * 60_000
}

function firstAllowedAt(setting: BotLookAround, armedAt: number): number {
  return armedAt + lookAroundIntervalMs(setting.every)
}

/** The slot due now, as its hour on the clock whatever the bot's spread, so a look from before the
 *  spread or inside it still takes its slot. Null: before its start, before its first interval,
 *  already looked, or from an earlier day.
 *  A slot the host slept through is caught up on its first awake tick until the next slot, the
 *  same day; a look the host's sleep cut short leaves its slot to be tried again. */
export function lookAroundDueAt(
  bot: Pick<Bot, 'id' | 'lookAround'> & Partial<Pick<Bot, 'agent'>>,
  state: BotLookState,
  now: number,
  /** False reads a slot waiting out its retry after a look sleep cut short as due, for Up next. */
  retrySpacing = true,
  /** The Look around agent's selected saved account (see `usageLimitedUntil`). */
  selectedAccount?: string
): number | null {
  if (state.armedAt === undefined) {
    return null
  }
  const setting = botLookAround(bot)
  const spread = lookAroundSpreadMs(bot.id)
  const slot = latestAutomationOccurrenceAtOrBefore(
    lookAroundSchedule(setting),
    state.armedAt,
    now - spread
  )
  if (
    slot === null ||
    slot < firstAllowedAt(setting, state.armedAt) ||
    slot < startOfLocalDay(now) ||
    slot + spread < (setting.since ?? 0) ||
    now < usageLimitedUntil(state.runs, selectedAccount, setting.agentSetup?.agent ?? bot.agent) ||
    slot - lastRunStartedAt(state.runs) < LOOK_RECENT_MS ||
    slotTaken(state.runs, slot, retrySpacing ? now : Number.POSITIVE_INFINITY)
  ) {
    return null
  }
  return slot
}

/** When the next look starts, for Up next's "Next look"; undefined before the first conversation. */
export function lookAroundNextAt(
  bot: Pick<Bot, 'id' | 'lookAround'> & Partial<Pick<Bot, 'agent'>>,
  state: BotLookState,
  now: number,
  selectedAccount?: string
): number | undefined {
  if (state.armedAt === undefined) {
    return undefined
  }
  const setting = botLookAround(bot)
  const spread = lookAroundSpreadMs(bot.id)
  // A usage limit holds looks until its reset, which then catches up a slot still owed that day.
  const until = usageLimitedUntil(
    state.runs,
    selectedAccount,
    setting.agentSetup?.agent ?? bot.agent
  )
  // A slot within LOOK_RECENT_MS of the last look is skipped (see `lookAroundDueAt`), so it is never next.
  const after = Math.max(
    now - spread,
    firstAllowedAt(setting, state.armedAt) - 1,
    until - spread,
    lastRunStartedAt(state.runs) + LOOK_RECENT_MS - 1
  )
  const next =
    nextAutomationOccurrenceAfter(lookAroundSchedule(setting), state.armedAt, after) + spread
  if (until === 0) {
    return next
  }
  // The owed slot's catch-up: at the reset, or once its retry spacing ends, unless a new slot
  // comes first.
  const ended = state.runs.findLast((run) => run.endedAt !== undefined)?.endedAt ?? 0
  const catchUp = [until, ended + ASLEEP_RETRY_AFTER_MS].find(
    (at) =>
      at > now &&
      at >= until &&
      at < next &&
      lookAroundDueAt(bot, state, at, true, selectedAccount) !== null
  )
  return catchUp ?? next
}
