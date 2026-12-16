// `orca bot env`: the names of a bot's own environment variables. Only a person sets them, in Orca.
import { BOTS_ENV_RUNTIME_CAPABILITY } from '../../shared/bot-runtime-capabilities'
import type { BotEnvName } from '../../shared/bots/bot-env'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { assertHostCapability } from '../accounts/host-sign-in-driver'
import { callBots } from './bot'
import { botCommandTarget } from './bot-tools'

export const BOT_ENV_HANDLERS: Record<string, CommandHandler> = {
  'bot env': async (context) => {
    await assertHostCapability(
      context,
      BOTS_ENV_RUNTIME_CAPABILITY,
      'Update Orca on that computer to give bots their own environment variables.'
    )
    const result = await callBots<{ env: BotEnvName[] }>(
      context.client,
      'bots.env.list',
      await botCommandTarget(context)
    )
    printResult(result, context.json, ({ env }) =>
      env.length > 0
        ? env.map((row) => row.key).join('\n')
        : 'No environment variables of its own. Add them in the bot’s settings in Orca.'
    )
  }
}
