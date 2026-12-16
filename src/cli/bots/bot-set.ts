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
    if (flags.has('native-memory')) {
      const value = getRequiredStringFlag(flags, 'native-memory')
      if ((value !== 'on' && value !== 'off') || flags.has('model') || flags.has('effort')) {
        throw new RuntimeClientError(
          'invalid_argument',
          'Use --native-memory on or off separately from model changes.'
        )
      }
      const bot = await findBot(client, selector)
      const result = await callBots<{ bot: Bot }>(client, 'bots.update', {
        botId: bot.id,
        updates: { nativeMemory: { on: value === 'on' } }
      })
      printResult(
        result,
        json,
        ({ bot: updated }) =>
          `Native memory ${updated.nativeMemory?.on === false ? 'off' : 'on'} for ${updated.name}. Start a fresh chat to exclude earlier context.`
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
