import type { CommandHandler } from '../dispatch/dispatch'
import { getRequiredStringFlag, getOptionalStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { HOME_ROTATION_OFF, BotHomeRotationSetting } from '../../shared/bots/bot-home-rotation'
import type { Bot } from '../../shared/bot-types'
import { callBots, findBot } from './bot'

export const BOT_HOME_ROTATION_HANDLERS: Record<string, CommandHandler> = {
  'bot home-rotation get': async ({ flags, client, json }) => {
    const bot = await findBot(client, getRequiredStringFlag(flags, 'bot'))
    console.log(
      JSON.stringify(
        json
          ? { botId: bot.id, policy: bot.homeRotation ?? null }
          : (bot.homeRotation?.setting ?? HOME_ROTATION_OFF),
        null,
        2
      )
    )
  },
  'bot home-rotation set': async ({ flags, client, json }) => {
    if (flags.has('on') && flags.has('off')) {
      throw new RuntimeClientError('invalid_argument', 'Use --on or --off, not both.')
    }
    const bot = await findBot(client, getRequiredStringFlag(flags, 'bot'))
    const setting = { ...(bot.homeRotation?.setting ?? HOME_ROTATION_OFF) }
    if (flags.has('on')) {
      setting.on = true
    }
    if (flags.has('off')) {
      setting.on = false
    }
    for (const [flag, field] of [
      ['after-turns', 'afterTurns'],
      ['context-tokens', 'contextTokens']
    ] as const) {
      const value = getOptionalStringFlag(flags, flag)
      if (value !== undefined) {
        setting[field] = value === 'none' ? null : Number(value)
      }
    }
    const daily = getOptionalStringFlag(flags, 'daily-at')
    if (daily !== undefined) {
      setting.dailyAt = daily === 'none' ? null : daily
    }
    const save = getOptionalStringFlag(flags, 'save-open-items')
    if (save !== undefined) {
      if (save !== 'yes' && save !== 'no') {
        throw new RuntimeClientError('invalid_argument', '--save-open-items must be yes or no.')
      }
      setting.saveOpenItems = save === 'yes'
    }
    const parsed = BotHomeRotationSetting.safeParse(setting)
    if (!parsed.success) {
      throw new RuntimeClientError(
        'invalid_argument',
        parsed.error.issues.map((issue) => issue.message).join('; ')
      )
    }
    const result = await callBots<{ bot: Bot }>(client, 'bots.update', {
      botId: bot.id,
      updates: { homeRotation: parsed.data }
    })
    printResult(result, json, (value) => JSON.stringify(value.bot.homeRotation?.setting, null, 2))
  }
}
