import { BotUsageParams } from '../../../../../../shared/agent-usage/analytics/bot-usage'
import { readBotUsage } from '../../../../../bots/bot-usage'
import { namedOrCallerBot } from '../access/caller-bot'
import { defineMethod } from '../../../core'

export const BOT_USAGE_METHOD = defineMethod({
  name: 'bots.usage',
  permission: 'workspace',
  share: 'not-shared',
  callers: { phone: 'refused', teammate: 'refused' },
  params: BotUsageParams,
  handler: async (params, context) => {
    const { bot } = namedOrCallerBot(params, context)
    return readBotUsage(context.runtime, bot, params.from, params.to)
  }
})
