import type { CommandHandler } from '../dispatch/dispatch'
import { getRequiredStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { pluginDevWatchConfirmFor } from '../plugins/dev-watch/plugin-dev-watch-approval'
import { callBots, type BotsListResult } from './bot'

export const BOT_REMOVE_HANDLERS: Record<string, CommandHandler> = {
  'bot remove': async ({ flags, client, json }) => {
    const selector = getRequiredStringFlag(flags, 'bot').trim()
    if (!selector) {
      throw new RuntimeClientError('invalid_argument', 'Missing --bot <name|id>')
    }

    const { result: listed } = await callBots<BotsListResult>(client, 'bots.list')
    const matches = listed.bots.filter(
      (entry) => entry.name.toLowerCase() === selector.toLowerCase()
    )
    const bot = listed.bots.find((entry) => entry.id === selector) ?? matches[0]
    if (!listed.bots.some((entry) => entry.id === selector) && matches.length > 1) {
      throw new RuntimeClientError(
        'invalid_argument',
        `More than one bot is named ${JSON.stringify(selector)}; pass its bot id with --bot.`
      )
    }
    if (!bot) {
      throw new RuntimeClientError(
        'not_found',
        `No bot named ${JSON.stringify(selector)} or with that id exists on this computer.`
      )
    }

    if (flags.get('yes') !== true) {
      const confirm = pluginDevWatchConfirmFor(json)
      const warning =
        `Permanently remove ${bot.name} (${bot.id}), its bot home and memory, and its group and ` +
        'automation assignments? Its home workspace processes will be stopped. Worktrees assigned ' +
        'to it will be kept.'
      if (!confirm) {
        throw new RuntimeClientError(
          'confirmation_required',
          `${warning} Re-run with --yes to confirm.`
        )
      }
      if (!(await confirm(`${warning} [y/N] `))) {
        console.log('Cancelled; nothing changed.')
        process.exitCode = 1
        return
      }
    }

    const removed = await callBots<{ deleted: boolean }>(client, 'bots.delete', {
      botId: bot.id,
      deleteFolder: true
    })
    if (!removed.result.deleted) {
      throw new RuntimeClientError('not_found', `Bot ${JSON.stringify(bot.name)} was not removed.`)
    }
    printResult(removed, json, () => `Removed ${bot.name} and its bot home.`)
  }
}
