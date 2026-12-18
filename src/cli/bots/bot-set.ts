import type { Bot } from '../../shared/bot-types'
import { getRequiredStringFlag } from '../arguments/flags'
import { applyBotAgentSetupEdit, getBotAgentSetupEdit } from '../automations/automation-bot-create'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { callBots, findBot } from './bot'

export const BOT_SET_HANDLERS: Record<string, CommandHandler> = {
  'bot set': async ({ flags, client, json }) => {
    const selector = getRequiredStringFlag(flags, 'bot')
    if (flags.has('devin-account')) {
      if (flags.has('model') || flags.has('effort')) {
        throw new RuntimeClientError('invalid_argument', 'Set the Devin account separately.')
      }
      const value = getRequiredStringFlag(flags, 'devin-account').toLowerCase()
      const devinAccountId = value === 'default' ? null : value
      const bot = await findBot(client, selector)
      const result = await callBots<{ bot: Bot }>(client, 'bots.update', {
        botId: bot.id,
        updates: { devinAccountId }
      })
      if ((result.result.bot.devinAccountId ?? null) !== devinAccountId) {
        throw new RuntimeClientError('invalid_argument', 'The host did not save the Devin account.')
      }
      printResult(
        result,
        json,
        () =>
          'Updated the Devin account for new chats in the bot’s home. Existing chats keep their original account.'
      )
      return
    }
    const edit = getBotAgentSetupEdit(flags)
    if (edit?.kind !== 'set') {
      throw new RuntimeClientError('invalid_argument', 'Pass --model, --effort or both.')
    }

    const bot = await findBot(client, selector)
    const launch = applyBotAgentSetupEdit(bot, edit)?.launch
    if (
      !launch ||
      (flags.has('model') && launch.model !== flags.get('model')) ||
      (flags.has('effort') && launch.options?.effort !== flags.get('effort'))
    ) {
      throw new RuntimeClientError('invalid_argument', 'Invalid launch choice')
    }

    const result = await callBots<{ bot: Bot }>(client, 'bots.update', {
      botId: bot.id,
      updates: { launch }
    })
    printResult(result, json, ({ bot: updated }) => {
      const model = updated.launch?.model ?? 'the default model'
      const effort = updated.launch?.options?.effort
      const effortNote = effort ? ` (effort ${effort})` : ''
      return `Updated ${updated.name} to use ${model}${effortNote}. On hosts that sync bot settings to open chats, chats using its defaults switch on their next turn.`
    })
  }
}
