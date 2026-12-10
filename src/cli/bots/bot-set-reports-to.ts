// `orca bot set --reports-to`: the capability-checked write, and its refusals and result in words.
import { z } from 'zod'
import { botOfAddress } from '../../shared/bot-roster'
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

/** `--reports-to owner` clears the manager; a bot named that is reached by its id. */
const OWNER = 'owner'

/** The bot `--reports-to` names, or null for the owner. */
export function botReportsToTarget(bots: readonly Bot[], to: string): Bot | null {
  if (to.toLowerCase() === OWNER) {
    return null
  }
  const manager = botOfAddress(bots, to)
  if (!manager) {
    throw new RuntimeClientError('invalid_argument', `No bot named ${to}`)
  }
  return manager
}

// The host refuses with one of two codes. Which saved line caused it is read from `bots`, the list this
// command already fetched; that list may be older than the answer, so a cause is named only when the
// list shows it.
function refusal(code: string, bots: readonly Bot[], bot: Bot, manager: Bot | null): string | null {
  if (!manager || (code !== BOT_REPORTS_TO_UNKNOWN && code !== BOT_REPORTS_TO_CYCLE)) {
    return null
  }
  const name = JSON.stringify(bot.name)
  const under = JSON.stringify(manager.name)
  const unchanged = `${name} was not changed:`
  if (manager.id === bot.id) {
    return `${unchanged} a bot cannot report to itself. Use --reports-to owner to clear it.`
  }
  // The command names the bot by id, and only an id made of plain characters: a name can hold `$` or
  // a backquote, which a shell would expand in a pasted command.
  const clear = /^[\w-]+$/.test(manager.id)
    ? `clear the line of ${under} first: orca bot set --bot ${manager.id} --reports-to owner`
    : `clear the line of ${under} first, with --reports-to owner.`
  const line = botReportingLine(bots, manager.id)
  if (code === BOT_REPORTS_TO_CYCLE && line.above.includes(bot.id)) {
    return `${unchanged} ${under} reports to ${name}, directly or through another bot, so filing ${name} under it would make a loop. To file ${name} there, ${clear}`
  }
  if (line.damage === code) {
    const damage =
      code === BOT_REPORTS_TO_CYCLE ? 'loops' : 'names a bot that is no longer on this host'
    return `${unchanged} the saved line above ${under} ${damage}, so no bot can be filed under ${under}. To repair it, ${clear}`
  }
  return code === BOT_REPORTS_TO_CYCLE
    ? `${unchanged} under ${under} it would be saved in a loop. Run \`orca bot list\` for the lines as they are now.`
    : `${unchanged} ${under} is no longer on this host. Run \`orca bot list\`.`
}

/** `bots.update` on a host that stores reporting lines; an older host's strict update would refuse the field. */
export function updateBotWithReportsTo(
  client: HandlerContext['client'],
  params: BotUpdateParams,
  bots: readonly Bot[],
  bot: Bot,
  manager: Bot | null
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
    .catch((error: unknown) => {
      if (error instanceof RuntimeClientError) {
        const message = refusal(error.code, bots, bot, manager)
        if (message) {
          throw new RuntimeClientError(error.code, message)
        }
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
  const topId = saved.bot.reportsTo
  if (topId === undefined) {
    return `${name} now reports to your owner.`
  }
  const top = JSON.stringify(bots.find((entry) => entry.id === topId)?.name ?? topId)
  const filed =
    manager && manager.id !== topId
      ? ` ${JSON.stringify(manager.name)} reports to ${top}, so ${name} is filed there too.`
      : ''
  const moved = saved.moved ?? []
  const followed =
    moved.length > 0
      ? ` Its own reports moved with it: ${moved.map((entry) => JSON.stringify(entry.name)).join(', ')}.`
      : ''
  return `${name} now reports to ${top}.${filed}${followed}`
}
