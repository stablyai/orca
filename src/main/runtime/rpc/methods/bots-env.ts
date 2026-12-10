// bots.env.*: a bot's own environment variables. Anyone who can reach the bot reads their names, never
// their values. Only a person saves them, from Orca or a phone: any agent's `orca` CLI is refused, so
// a bot never sets variables on itself or on another bot's chats.
import { BotEnvList, BotEnvSave } from '../../../../shared/rpc-contract/bots-env-params'
import { botHomeFolder } from '../../../bots/bot-home'
import { type BotEnvOwner, botEnvNames, saveBotEnv } from '../../../bots/bot-env-store'
import type { Bot } from '../../../../shared/bot-types'
import { defineMethod, InvalidArgumentError } from '../core'
import { isAgentRpcCaller } from '../callers/rpc-caller-identity'
import { refuseFromLook, targetBot } from './bots-tools-target'

const botEnvOwner = (bot: Bot): BotEnvOwner => ({ folder: botHomeFolder(bot), botId: bot.id })

const failure = (error: unknown): InvalidArgumentError =>
  new InvalidArgumentError(error instanceof Error ? error.message : String(error))

export const BOT_ENV_METHODS = [
  defineMethod({
    name: 'bots.env.list',
    permission: 'workspace',
    share: 'not-shared',
    params: BotEnvList,
    handler: async (params, context) => {
      const bot = targetBot(params, context)
      try {
        return { env: await botEnvNames(botEnvOwner(bot)) }
      } catch (error) {
        console.warn("[bots] the bot's environment variables could not be read", bot.id, error)
        throw new InvalidArgumentError(
          'Orca can’t open this bot’s saved variables on this computer. Clear them and enter them again.'
        )
      }
    }
  }),
  defineMethod({
    name: 'bots.env.save',
    permission: 'workspace',
    share: 'not-shared',
    params: BotEnvSave,
    handler: async (params, context) => {
      if (!context.caller || isAgentRpcCaller(context.caller)) {
        throw new InvalidArgumentError('Change a bot’s environment variables in Orca.')
      }
      refuseFromLook(params, context)
      const bot = targetBot(params, context)
      try {
        // Running chats keep the variables they started with; the next start gets these.
        const { bots } = context.runtime
        const stillHere = (): boolean =>
          !bots.isDeleting(bot.id) && bots.list().some((entry) => entry.id === bot.id)
        return { env: await saveBotEnv(botEnvOwner(bot), params.env, stillHere) }
      } catch (error) {
        throw failure(error)
      }
    }
  })
]
