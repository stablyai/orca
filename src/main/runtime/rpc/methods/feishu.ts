import { FeishuBotSetParams } from '../../../../shared/rpc-contract/feishu-params'
import { botOfToken } from '../../../bots/bot-of-caller'
import { defineMethod, InvalidArgumentError } from '../core'

export const FEISHU_METHODS = [
  defineMethod({
    name: 'feishu.bot.set',
    permission: 'workspace',
    params: FeishuBotSetParams,
    handler: async ({ botToken, botId, on, profile }, ctx) => {
      if (botOfToken(ctx.runtime, botToken, ctx.pairedDeviceId).kind !== 'owner') {
        throw new InvalidArgumentError('Only your owner can turn Feishu triggers on or off.')
      }
      if (!on && profile !== undefined) {
        throw new InvalidArgumentError('Pass --profile with --on.')
      }
      ctx.runtime.bots.assertEnabled()
      const bot = await ctx.runtime.bots.update(botId, () => ({
        feishu: on ? (profile ?? true) : false
      }))
      return { bot: { id: bot.id, name: bot.name, feishu: on, feishuProfile: profile } }
    }
  })
] as const
