import { BotUsageParams } from '../../../../shared/agent-usage/analytics/bot-usage'
import { readBotUsage } from '../../../bots/bot-usage'
import { namedOrCallerBot } from './bots-caller-bot'
import { defineMethod, notShared } from '../core'

export const BOT_USAGE_METHOD = defineMethod({
  name: 'bots.usage',
  ...notShared('workspace'),
  params: BotUsageParams,
  handler: async (params, context) => {
    const { bot } = namedOrCallerBot(params, context)
    return readBotUsage(context.runtime, bot, params.from, params.to)
  }
})
