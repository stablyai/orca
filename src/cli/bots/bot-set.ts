// `orca bot set`: one bot's settings from the CLI. Today that is who it reports to.
import { z } from 'zod'
import { botOfAddress } from '../../shared/bot-roster'
import { BOTS_REPORTS_TO_RUNTIME_CAPABILITY } from '../../shared/bot-runtime-capabilities'
import type { Bot } from '../../shared/bot-types'
import { BOT_REPORTS_TO_CYCLE, BOT_REPORTS_TO_UNKNOWN } from '../../shared/bots/bot-reporting-line'
import type { BotUpdateResult } from '../../shared/rpc-contract/bots-params'
import { getRequiredStringFlag } from '../arguments/flags'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { type BotsListResult, callBots } from './bot'

const HostStatus = z.object({ capabilities: z.array(z.string()).optional() })

/** `--reports-to owner` clears the manager; a bot named that is reached by its id. */
const OWNER = 'owner'

function named(bots: readonly Bot[], selector: string): Bot {
  const bot = botOfAddress(bots, selector)
  if (!bot) {
    throw new RuntimeClientError('invalid_argument', `No bot named ${selector}`)
  }
  return bot
}

function refusal(code: string, bot: Bot, manager: Bot | null): string | null {
  const name = JSON.stringify(bot.name)
  if (code === BOT_REPORTS_TO_UNKNOWN) {
    return `${name} was not changed: the bot it would report to is no longer on this host. Run \`orca bot list\`.`
  }
  if (code !== BOT_REPORTS_TO_CYCLE || !manager) {
    return null
  }
  return manager.id === bot.id
    ? `${name} was not changed: a bot cannot report to itself. Use --reports-to owner to clear it.`
    : `${name} was not changed: ${JSON.stringify(manager.name)} already reports to ${name}, directly or through another bot, so this would make a loop.`
}

export const BOT_SET_HANDLERS: Record<string, CommandHandler> = {
  'bot set': async ({ flags, client, json }) => {
    const selector = getRequiredStringFlag(flags, 'bot')
    const to = getRequiredStringFlag(flags, 'reports-to')
    const { bots } = (await callBots<BotsListResult>(client, 'bots.list')).result
    const bot = named(bots, selector)
    const manager = to.toLowerCase() === OWNER ? null : named(bots, to)
    const params = { botId: bot.id, updates: { reportsTo: manager?.id ?? null } }
    const result = await client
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
          const message = refusal(error.code, bot, manager)
          if (message) {
            throw new RuntimeClientError(error.code, message)
          }
        }
        throw error
      })
    // Everything printed is what the host saved in its own queue: the list above may be older by now,
    // so it only lends a name to an id, and a host that names no moved reports gets none named.
    printResult(result, json, (value) => {
      const name = JSON.stringify(bot.name)
      const topId = value.bot.reportsTo
      if (topId === undefined) {
        return `${name} now reports to your owner.`
      }
      const top = JSON.stringify(bots.find((entry) => entry.id === topId)?.name ?? topId)
      const filed =
        manager && manager.id !== topId
          ? ` ${JSON.stringify(manager.name)} reports to ${top}, so ${name} is filed there too.`
          : ''
      const moved = value.moved ?? []
      const followed =
        moved.length > 0
          ? ` Its own reports moved with it: ${moved.map((entry) => JSON.stringify(entry.name)).join(', ')}.`
          : ''
      return `${name} now reports to ${top}.${filed}${followed}`
    })
  }
}
