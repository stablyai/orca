import { getOptionalStringFlag, getRequiredStringFlag } from '../arguments/flags'
import { findBot } from '../bots/bot'
import type { CommandHandler } from '../dispatch/dispatch'
import { caller } from '../google/google'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'

export const FEISHU_HANDLERS: Record<string, CommandHandler> = {
  'feishu bot': async (ctx) => {
    const on = ctx.flags.get('on') === true
    if (on === (ctx.flags.get('off') === true)) {
      throw new RuntimeClientError('invalid_argument', 'Pass one of --on or --off.')
    }
    const profile = getOptionalStringFlag(ctx.flags, 'profile')
    if (!on && profile !== undefined) {
      throw new RuntimeClientError('invalid_argument', 'Pass --profile with --on.')
    }
    const bot = await findBot(ctx.client, getRequiredStringFlag(ctx.flags, 'bot'))
    const result = await ctx.client.call<{
      bot: { name: string; feishu: boolean; feishuProfile?: string }
    }>('feishu.bot.set', { ...caller(), botId: bot.id, on, profile })
    printResult(result, ctx.json, ({ bot: saved }) =>
      saved.feishu
        ? `Feishu and Lark triggers are on for ${saved.name} using ${saved.feishuProfile ? `lark-cli profile ${saved.feishuProfile}` : 'the default lark-cli profile'} on its host.`
        : `Feishu and Lark triggers are off for ${saved.name}.`
    )
  }
}
