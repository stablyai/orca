// Upcoming in a bot's Activity list: its routines, automations and waits as one list in a fixed order.
import { automationPausedBot } from '#shared/automations/automation-paused-bot'
import { tidyUpSupported, type Bot } from '#shared/bot-types'
import type { BotActivity } from '#shared/bots/work/bot-activity-model'
import type { BotAutomationRow } from '#shared/bots/automations/bot-automation-rows'
import { botLookAround, lookAroundSupported } from '#shared/bots/look-around/bot-look-around'
import { botTidyUp } from '#shared/bots/soul-memory/bot-tidy-up'

/** `on`: its own switch is on and its bot isn't paused; `off` on a built-in means its own switch is off. */
export type BotUpcomingRow = { key: string; on: boolean } & (
  | { kind: 'look-around'; off: boolean }
  | { kind: 'tidy-up'; off: boolean }
  | { kind: 'automation'; row: BotAutomationRow }
  | { kind: 'wait'; row: BotAutomationRow }
)

/** Oldest first, so a row never moves when its switch flips; hosts before `createdAt` order by id. */
function byCreation(a: BotAutomationRow, b: BotAutomationRow): number {
  return (a.createdAt ?? 0) - (b.createdAt ?? 0) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
}

export function botUpcomingRows(
  bot: Bot,
  activity: Pick<BotActivity, 'automations' | 'waits'>
): BotUpcomingRow[] {
  const rows: BotUpcomingRow[] = []
  const runs = ({ automation }: BotAutomationRow): boolean =>
    automation.enabled && !automationPausedBot(automation, [bot])
  if (tidyUpSupported(bot.agent)) {
    const tidyUpOn = botTidyUp(bot).on
    rows.push({ kind: 'tidy-up', key: 'tidy-up', on: !bot.paused && tidyUpOn, off: !tidyUpOn })
  }
  // Look around runs only for agents Orca can hold to reads.
  if (lookAroundSupported(bot.agent)) {
    const lookAroundOn = botLookAround(bot).on
    rows.push({
      kind: 'look-around',
      key: 'look-around',
      on: !bot.paused && lookAroundOn,
      off: !lookAroundOn
    })
  }
  for (const row of [...activity.automations].sort(byCreation)) {
    rows.push({ kind: 'automation', key: `automation:${row.key}`, row, on: runs(row) })
  }
  // Waits keep the host's order, soonest due first; they have no switch to flip.
  for (const row of activity.waits) {
    rows.push({ kind: 'wait', key: `wait:${row.key}`, row, on: runs(row) })
  }
  return rows
}
