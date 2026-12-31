import type { Bot } from '#shared/bot-types'
import { botOfSession } from '../../../../../bots/chats/bot-session-tabs'
import type { RuntimeBotsPart } from '../../../../agent-session/runtime-bots-part'
import { InvalidArgumentError, type RpcContext } from '../../../core'

/** A bot by id or name (any case), read from the roster alone: no bot's waits or items are built. */
export function botNamed(
  runtime: { parts: { bots: Pick<RuntimeBotsPart, 'records'> } },
  selector: string
): Bot {
  runtime.parts.bots.records.assertEnabled()
  const bots = runtime.parts.bots.records.list()
  const key = selector.toLowerCase()
  const bot =
    bots.find((entry) => entry.id === selector) ??
    bots.find((entry) => entry.name.toLowerCase() === key)
  if (!bot) {
    throw new InvalidArgumentError(`No bot named ${selector}`)
  }
  return bot
}

/** The bot with this id only, for a caller that already has one: no name, no check that bots are on. */
export function botById(
  context: { runtime: { parts: { bots: Pick<RuntimeBotsPart, 'records'> } } },
  botId: string
): Bot {
  const bot = context.runtime.parts.bots.records.list().find((entry) => entry.id === botId)
  if (!bot) {
    throw new InvalidArgumentError('bot_not_found')
  }
  return bot
}

/** The bot `botId` names, else the calling chat's; a session id names a chat only on its own host,
 *  so a paired client's claim names none. */
export function namedOrCallerBot(
  params: { botId?: string; callerSessionId?: string },
  context: Pick<RpcContext, 'runtime' | 'pairedDeviceId'>
): { bot: Bot; caller: string | undefined; callerBot: Bot | null } {
  const { runtime } = context
  runtime.parts.bots.records.assertEnabled()
  const caller = context.pairedDeviceId === undefined ? params.callerSessionId : undefined
  const callerBot = caller ? botOfSession(runtime.parts.bots.records, caller) : null
  const bot = params.botId
    ? runtime.parts.bots.records.list().find((entry) => entry.id === params.botId)
    : callerBot
  if (!bot) {
    throw new InvalidArgumentError(
      params.botId ? 'bot_not_found' : 'Name the bot with --bot, or run this from the bot’s chat.'
    )
  }
  return { bot, caller, callerBot }
}
