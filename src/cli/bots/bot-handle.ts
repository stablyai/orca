import type { Bot } from '../../shared/bot-types'
import { botHandle, BotHandleSchema } from '../../shared/bots/bot-handle'
import { BOT_FAILURE_COPY } from '../../shared/bots/bot-failure-copy'
import {
  BOT_HANDLE_NEEDS_UPDATE,
  isUnsupportedBotHandleUpdate
} from '../../shared/bots/bot-handle-compatibility'
import type { CommandHandler } from '../dispatch/dispatch'
import { getRequiredStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { callBots, findBot } from './bot'

export const BOT_HANDLE_HANDLERS: Record<string, CommandHandler> = {
  'bot handle': async ({ flags, client, json }) => {
    const clear = flags.get('clear') === true
    if (clear === flags.has('set')) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Use exactly one of --set <handle> or --clear.'
      )
    }
    const handle = clear ? null : getRequiredStringFlag(flags, 'set')
    if (handle !== null && !BotHandleSchema.safeParse(handle).success) {
      throw new RuntimeClientError('invalid_argument', BOT_FAILURE_COPY.handleInvalid)
    }
    const bot = await findBot(client, getRequiredStringFlag(flags, 'bot'))
    const response = await callBots<{ bot: Bot }>(client, 'bots.update', {
      botId: bot.id,
      updates: { handle }
    }).catch((error: unknown) => {
      if (isUnsupportedBotHandleUpdate(error)) {
        throw new RuntimeClientError('host_needs_update', BOT_HANDLE_NEEDS_UPDATE)
      }
      throw error
    })
    if ((response.result.bot.handle ?? null) !== handle) {
      throw new RuntimeClientError('host_needs_update', BOT_HANDLE_NEEDS_UPDATE)
    }
    printResult(response, json, ({ bot: saved }) => `Handle: ${botHandle(saved)}`)
  }
}
