import type { Bot } from '../../shared/bot-types'
import { getOptionalStringFlag, getRequiredStringFlag } from '../arguments/flags'
import { applyBotAgentSetupEdit, getBotAgentSetupEdit } from '../automations/automation-bot-create'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { callBots, findBot } from './bot'

export const BOT_SET_HANDLERS: Record<string, CommandHandler> = {
  'bot set': async ({ flags, client, json }) => {
    const selector = getRequiredStringFlag(flags, 'bot')
    const fallbackModel = getOptionalStringFlag(flags, 'fallback-model')
    const clearFallback = flags.has('no-fallback-model')
    if (fallbackModel && clearFallback) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Pass --fallback-model or --no-fallback-model, not both'
      )
    }
    const fallback = fallbackModel
      ? { fallbackModel }
      : clearFallback
        ? { fallbackModel: null }
        : undefined
    const edit = getBotAgentSetupEdit(flags)
    if (edit?.kind !== 'set' && !fallback) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Pass --model, --effort, --fallback-model or --no-fallback-model.'
      )
    }

    const bot = await findBot(client, selector)
    const launch = edit?.kind === 'set' ? applyBotAgentSetupEdit(bot, edit)?.launch : undefined
    if (
      edit?.kind === 'set' &&
      (!launch ||
        (flags.has('model') && launch.model !== flags.get('model')) ||
        (flags.has('effort') && launch.options?.effort !== flags.get('effort')))
    ) {
      throw new RuntimeClientError('invalid_argument', 'Invalid launch choice')
    }

    const result = await callBots<{ bot: Bot }>(client, 'bots.update', {
      botId: bot.id,
      updates: { ...(launch ? { launch } : {}), ...fallback }
    })
    printResult(result, json, ({ bot: updated }) => {
      const model = updated.launch?.model ?? 'the default model'
      const effort = updated.launch?.options?.effort
      const effortNote = effort ? ` (effort ${effort})` : ''
      const fallbackNote = `fallback ${updated.fallbackModel ?? '(none: a chat waits for room)'}`
      return `Updated ${updated.name} to use ${model}${effortNote}, ${fallbackNote}. On hosts that sync bot settings to open chats, chats using its defaults switch on their next turn.`
    })
  }
}
