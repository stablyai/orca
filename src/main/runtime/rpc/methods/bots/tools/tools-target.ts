// Which bot a bots.tools.* call is about, and whether its caller may change that bot's tools.
import type { Bot } from '#shared/bot-types'
import type { BotToolsTargetParams } from '#shared/rpc-contract/bots-tools-params'
import { botHomeFolder } from '../../../../../bots/workspaces/bot-home'
import { botOfSession } from '../../../../../bots/chats/bot-session-tabs'
import { botToolsEpoch } from '../../../../../bots/tools/bot-tools-revision'
import { InvalidArgumentError, type RpcContext } from '../../../core'

/** The bot named, or the one whose chat ran the command; a paired client's session names none. */
export function targetBot(params: BotToolsTargetParams, context: RpcContext): Bot {
  const { runtime } = context
  runtime.parts.bots.records.assertEnabled()
  const caller = context.pairedDeviceId === undefined ? params.callerSessionId : undefined
  const bot = params.botId
    ? runtime.parts.bots.records.list().find((entry) => entry.id === params.botId)
    : caller
      ? botOfSession(runtime.parts.bots.records, caller)
      : null
  if (!bot) {
    throw new InvalidArgumentError(
      params.botId ? 'bot_not_found' : 'Name the bot with --bot, or run this from the bot’s chat.'
    )
  }
  return bot
}

/** A look-around run only reads, so it changes no tools. */
export function refuseFromLook(params: BotToolsTargetParams, context: RpcContext): void {
  const caller = context.pairedDeviceId === undefined ? params.callerSessionId : undefined
  if (caller && context.runtime.parts.bots.lookAround.botOfLook(caller)) {
    throw new InvalidArgumentError('Looking around can only read.')
  }
}

/** Runs a write to the bot's tools and tells every window and device once it's saved. */
export async function notifyAfterToolWrite<T>(
  context: RpcContext,
  bot: Bot,
  write: () => Promise<T>
): Promise<T> {
  const folder = botHomeFolder(bot)
  const before = botToolsEpoch(folder)
  try {
    return await write()
  } finally {
    // Not only on success: a saved write can still throw while its old credentials are cleaned up.
    if (botToolsEpoch(folder) !== before) {
      context.runtime.parts.bots.notifyBotsChanged({ botIds: [bot.id], kinds: ['settings'] })
    }
  }
}
