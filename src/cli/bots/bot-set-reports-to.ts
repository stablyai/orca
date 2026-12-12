// `orca bot set --reports-to`: the capability-checked write, and its refusals and result in words.
import { z } from 'zod'
import { botOfAddress, parseBotAddress } from '../../shared/bot-roster'
import { BOTS_REPORTS_TO_RUNTIME_CAPABILITY } from '../../shared/bot-runtime-capabilities'
import type { Bot } from '../../shared/bot-types'
import {
  BOT_REPORTS_TO_CYCLE,
  BOT_REPORTS_TO_UNKNOWN,
  botReportingLine
} from '../../shared/bots/bot-reporting-line'
import type { BotUpdateParams, BotUpdateResult } from '../../shared/rpc-contract/bots-params'
import type { HandlerContext } from '../dispatch/dispatch'
import { RuntimeClientError } from '../runtime/connection/types'

const HostStatus = z.object({ capabilities: z.array(z.string()).optional() })

/** `--reports-to owner` clears the manager, whatever a bot is called: `bot:owner` is that bot. */
const OWNER = 'owner'

/** The bot `--reports-to` names, or null for the owner. `bot:<name or id>` is always a bot; a value
 *  that names none that way is tried whole, for a bot whose own name or id starts with `bot:`. */
export function botReportsToTarget<B extends Pick<Bot, 'id' | 'name'>>(
  bots: readonly B[],
  to: string
): B | null {
  if (to.toLowerCase() === OWNER) {
    return null
  }
  const manager = botOfAddress(bots, parseBotAddress(to) ?? to) ?? botOfAddress(bots, to)
  if (!manager) {
    throw new RuntimeClientError('invalid_argument', `No bot named ${to}`)
  }
  return manager
}

// Why the host refused, in words. `bots` is a list read after the refusal (null when that read failed):
// the list the command started from may be older than the host's answer, so a cause is named only when
// the later list shows it.
function refusal(code: string, bots: readonly Bot[] | null, bot: Bot, manager: Bot): string {
  const name = JSON.stringify(bot.name)
  const under = JSON.stringify(manager.name)
  const unchanged = `${name} was not changed:`
  const sameHost = 'the same host selection as this command'
  if (manager.id === bot.id) {
    return `${unchanged} a bot cannot report to itself. To clear its line, rerun with --reports-to owner, using ${sameHost}.`
  }
  // In words, with no command to paste: a printed one would drop this command's host selection, and
  // a bot's name or id is not safe to put on a shell line.
  const rerun = `rerun \`orca bot set\` for that bot with --reports-to owner, using ${sameHost}.`
  const clear = `clear the line of ${under} first: ${rerun}`
  const listed = bots?.some((entry) => entry.id === manager.id)
  const line = bots && listed ? botReportingLine(bots, manager.id) : null
  if (line && code === BOT_REPORTS_TO_CYCLE && line.above.includes(bot.id)) {
    // Each already above the other: the loop is saved, not one this command would have made.
    if (botReportingLine(bots ?? [], bot.id).above.includes(manager.id)) {
      return `${unchanged} its saved line already loops: ${name} and ${under} each report to the other, directly or through another bot. To open the loop, clear the line of ${under}: ${rerun}`
    }
    return `${unchanged} ${under} reports to ${name}, directly or through another bot, so filing ${name} under it would make a loop. To file ${name} there, ${clear}`
  }
  if (line && line.damage === code) {
    const damage = code === BOT_REPORTS_TO_CYCLE ? 'loops' : 'names a bot that is not on this host'
    return `${unchanged} the saved line above ${under} ${damage}, so no bot can be filed under ${under}. To repair it, ${clear}`
  }
  if (listed === false && code === BOT_REPORTS_TO_UNKNOWN) {
    return `${unchanged} ${under} is no longer on this host. Run \`orca bot list\` with ${sameHost}.`
  }
  if (!bots) {
    return `${unchanged} the host would not file it under ${under}, and its bots could not be listed again to show why. Run \`orca bot list\` with ${sameHost}.`
  }
  return `${unchanged} the host would not file it under ${under}, and its bots as listed now do not show why. The lines may have changed while this command ran. Run \`orca bot list\` with ${sameHost} to see them as they are now.`
}

/** `bots.update` on a host that stores reporting lines; an older host's strict update would refuse the
 *  field. `readBots` lists the host's bots again, to put a refusal in words. */
export function updateBotWithReportsTo(
  client: HandlerContext['client'],
  params: BotUpdateParams,
  bot: Bot,
  manager: Bot | null,
  readBots: () => Promise<readonly Bot[]>
) {
  return client
    .call<BotUpdateResult>('bots.update', params, {
      requestSelection: {
        paramsForStatus: (raw) => {
          const status = HostStatus.safeParse(raw)
          if (!status.success) {
            throw new RuntimeClientError(
              'invalid_runtime_response',
              'The Orca host returned an invalid status response.'
            )
          }
          if (!status.data.capabilities?.includes(BOTS_REPORTS_TO_RUNTIME_CAPABILITY)) {
            throw new RuntimeClientError(
              'incompatible_runtime',
              'This Orca host cannot store who a bot reports to yet. Update Orca on that host.'
            )
          }
          return params
        }
      }
    })
    .catch(async (error: unknown) => {
      if (
        manager &&
        error instanceof RuntimeClientError &&
        (error.code === BOT_REPORTS_TO_UNKNOWN || error.code === BOT_REPORTS_TO_CYCLE)
      ) {
        const bots = await readBots().catch(() => null)
        throw new RuntimeClientError(error.code, refusal(error.code, bots, bot, manager))
      }
      throw error
    })
}

/** What the host saved in its own queue. `bots` may be older by now, so it only lends a name to an
 *  id, and a host that names no moved reports gets none named. */
export function botReportsToSaved(
  bots: readonly Bot[],
  bot: Bot,
  manager: Bot | null,
  saved: BotUpdateResult
): string {
  const name = JSON.stringify(bot.name)
  const moved = (saved.moved ?? []).map((entry) => JSON.stringify(entry.name)).join(', ')
  const topId = saved.bot.reportsTo
  if (topId === undefined) {
    // Only a damaged or older line has a bot further down; the host files it directly under this one.
    const under = moved ? ` Bots further down its line now report to it directly: ${moved}.` : ''
    return `${name} now reports to your owner.${under}`
  }
  const top = JSON.stringify(bots.find((entry) => entry.id === topId)?.name ?? topId)
  // Only where the bot was filed: the bot asked for may report to the top through another bot.
  const where =
    manager && manager.id !== topId
      ? `, the top of the line ${JSON.stringify(manager.name)} is on`
      : ''
  const followed = moved ? ` Its own reports moved with it: ${moved}.` : ''
  return `${name} now reports to ${top}${where}.${followed}`
}
