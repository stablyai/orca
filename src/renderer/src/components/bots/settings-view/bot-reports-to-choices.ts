// What the Reports to control offers one bot, and the value each of its options carries.
import {
  botManagers,
  isBotReportsToId,
  planBotReportsTo,
  type ReportingBot
} from '../../../../../shared/bots/bot-reporting-line'

/** The owner's option. */
export const REPORTS_TO_OWNER = 'owner'
/** A stored line that loops or names a missing bot reads as the owner but is not the owner's. No option
 *  has this value, so the control shows its placeholder and picking You is a change that clears the line. */
export const REPORTS_TO_UNUSABLE = ''
// A bot's option carries its id behind this prefix, so no bot id, whatever a record holds, reads as
// the owner's option or as the placeholder.
const BOT_PREFIX = 'bot:'

export type ReportsToChoice<B> = {
  bot: B
  value: string
  /** False for the saved manager when a save would refuse it or file the bot elsewhere. */
  pickable: boolean
}

/** The option that shows as saved, and the bots offered: only what a save keeps as chosen, so
 *  top-level bots that don't report to this one and whose id `bots.update` takes as a manager. */
export function reportsToChoices<B extends ReportingBot>(
  bots: readonly B[],
  bot: B
): { stored: string; choices: ReportsToChoice<B>[] } {
  const manager = botManagers(bots).get(bot.id)
  const kept = (other: B): boolean => {
    const plan = planBotReportsTo(bots, bot.id, other.id)
    return isBotReportsToId(other.id) && plan.ok && plan.reportsTo === other.id
  }
  const unset = bot.reportsTo === undefined ? REPORTS_TO_OWNER : REPORTS_TO_UNUSABLE
  return {
    stored: manager ? `${BOT_PREFIX}${manager.id}` : unset,
    // The saved manager is listed so the control can show it. When a save would refuse it or file the
    // bot elsewhere, as under a manager on a damaged or older line, it shows but cannot be picked.
    choices: bots
      .filter((other) => other.id === manager?.id || kept(other))
      .map((other) => ({ bot: other, value: `${BOT_PREFIX}${other.id}`, pickable: kept(other) }))
  }
}

/** The manager a picked option saves; null is the owner. */
export function reportsToPicked(value: string): string | null {
  return value === REPORTS_TO_OWNER ? null : value.slice(BOT_PREFIX.length)
}
