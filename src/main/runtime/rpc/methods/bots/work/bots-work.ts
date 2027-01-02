// A bot's work record over RPC: `orca bot work list`, and `forget` when its owner starts fresh.
import type { BotWorkListResult } from '#shared/bots/work/bot-work-list'
import type { Bot } from '#shared/bot-types'
import { BotWorkForget, BotWorkList } from '#shared/rpc-contract/bots-work-params'
import { botOfSession } from '../../../../../bots/chats/bot-session-tabs'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../../../core'
import { BOT_WORKER_ARCHIVE_READ_RPC_METHOD } from './worker-archive-read'

/** A session id names a chat only on its own host, so a paired client's claim names none. */
function callerOf(callerSessionId: string | undefined, context: RpcContext): string | undefined {
  return context.pairedDeviceId === undefined ? callerSessionId : undefined
}

/** The named bot, else the one whose chat runs the command. A bot acts only on its own work; --bot
 *  is for its owner's own terminal. */
function botOf(params: { botId?: string; callerSessionId?: string }, context: RpcContext): Bot {
  const { runtime } = context
  const caller = callerOf(params.callerSessionId, context)
  const callerBot = caller ? botOfSession(runtime.parts.bots.records, caller) : null
  if (callerBot && params.botId && params.botId !== callerBot.id) {
    throw new InvalidArgumentError('A bot can reach only its own work.')
  }
  const bot = params.botId
    ? runtime.parts.bots.records.list().find((entry) => entry.id === params.botId)
    : callerBot
  if (!bot) {
    throw new InvalidArgumentError('Name the bot with --bot, or run this from the bot’s chat.')
  }
  return bot
}

export const BOT_WORK_METHODS = [
  defineMethod({
    name: 'bots.work.list',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotWorkList,
    handler: async (params, context): Promise<BotWorkListResult> => {
      context.runtime.parts.bots.records.assertEnabled()
      const bot = botOf(params, context)
      return { items: await context.runtime.parts.bots.botWork.list(bot.id), botName: bot.name }
    }
  }),
  defineMethod({
    name: 'bots.work.forget',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotWorkForget,
    handler: async (params, context) => {
      context.runtime.parts.bots.records.assertEnabled()
      const caller = callerOf(params.callerSessionId, context)
      const botId = caller
        ? botOfSession(context.runtime.parts.bots.records, caller)?.id
        : undefined
      return {
        forgotten: caller ? await context.runtime.parts.bots.botWork.forget(caller, botId) : false
      }
    }
  }),
  BOT_WORKER_ARCHIVE_READ_RPC_METHOD
]
