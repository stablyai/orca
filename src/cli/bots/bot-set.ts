// `orca bot set`: an existing bot's settings from the CLI: the model and effort it runs on, and the bot it reports to.
import { botOfAddress } from '../../shared/bot-roster'
import type { BotUpdateResult } from '../../shared/rpc-contract/bots-params'
import { getRequiredStringFlag } from '../arguments/flags'
import { applyBotAgentSetupEdit, getBotAgentSetupEdit } from '../automations/automation-bot-create'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { type BotsListResult, callBots } from './bot'
import { botReportsToSaved, botReportsToTarget, updateBotWithReportsTo } from './bot-set-reports-to'

export const BOT_SET_HANDLERS: Record<string, CommandHandler> = {
  'bot set': async ({ flags, client, json }) => {
    const selector = getRequiredStringFlag(flags, 'bot')
    const edit = getBotAgentSetupEdit(flags)
    const to = flags.has('reports-to') ? getRequiredStringFlag(flags, 'reports-to') : undefined
    if (edit?.kind !== 'set' && to === undefined) {
      // What is missing, with no rerun to follow: one printed here would drop the host selection.
      throw new RuntimeClientError(
        'invalid_argument',
        'Nothing to change: no --model, --effort or --reports-to was given.'
      )
    }

    // One list answers both names: the bot, and the bot it would report to.
    const { bots } = (await callBots<BotsListResult>(client, 'bots.list')).result
    const bot = botOfAddress(bots, selector)
    if (!bot) {
      throw new RuntimeClientError('invalid_argument', `No bot named ${selector}`)
    }
    const launch = edit?.kind === 'set' ? applyBotAgentSetupEdit(bot, edit)?.launch : undefined
    if (
      edit?.kind === 'set' &&
      (!launch ||
        (flags.has('model') && launch.model !== flags.get('model')) ||
        (flags.has('effort') && launch.options?.effort !== flags.get('effort')))
    ) {
      throw new RuntimeClientError('invalid_argument', 'Invalid launch choice')
    }
    const manager = to === undefined ? undefined : botReportsToTarget(bots, to)

    const params = {
      botId: bot.id,
      updates: {
        ...(launch ? { launch } : {}),
        ...(manager === undefined ? {} : { reportsTo: manager?.id ?? null })
      }
    }
    // Only a reporting line asks the host first: one from before it refuses the unknown field.
    const result =
      manager === undefined
        ? await callBots<BotUpdateResult>(client, 'bots.update', params)
        : await updateBotWithReportsTo(client, params, bot, manager, async () => {
            return (await callBots<BotsListResult>(client, 'bots.list')).result.bots
          })
    printResult(result, json, (saved) => {
      const lines: string[] = []
      if (launch) {
        const model = saved.bot.launch?.model ?? 'the default model'
        const effort = saved.bot.launch?.options?.effort
        const effortNote = effort ? ` (effort ${effort})` : ''
        lines.push(
          `Updated ${saved.bot.name} to use ${model}${effortNote}. On hosts that sync bot settings to open chats, chats using its defaults switch on their next turn.`
        )
      }
      if (manager !== undefined) {
        lines.push(botReportsToSaved(bots, bot, manager, saved))
      }
      return lines.join('\n')
    })
  }
}
