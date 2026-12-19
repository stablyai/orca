import type { OrcaRuntimeService } from '../../orca-runtime'
import type { Bot } from '../../../../shared/bot-types'
import { botOfSession } from '../../../bots/bot-session-tabs'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { InvalidArgumentError, type RpcContext } from '../core'

/** A bot by id or name (any case), read from the roster alone: no bot's waits or items are built. */
export function botNamed(runtime: OrcaRuntimeService, selector: string): Bot {
  runtime.bots.assertEnabled()
  const bots = runtime.bots.list()
  const key = selector.toLowerCase()
  const bot =
    bots.find((entry) => entry.id === selector) ??
    bots.find((entry) => entry.name.toLowerCase() === key)
  if (!bot) {
    throw new InvalidArgumentError(`No bot named ${selector}`)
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
  runtime.bots.assertEnabled()
  const caller = context.pairedDeviceId === undefined ? params.callerSessionId : undefined
  const callerBot = caller ? botOfSession(runtime.bots, caller) : null
  const bot = params.botId
    ? runtime.bots.list().find((entry) => entry.id === params.botId)
    : callerBot
  if (!bot) {
    throw new InvalidArgumentError(
      params.botId ? 'bot_not_found' : 'Name the bot with --bot, or run this from the bot’s chat.'
    )
  }
  return { bot, caller, callerBot }
}

/** A bot by id or name (any case), read from the roster alone: no bot's waits or items are built. */
export function botNamed(runtime: OrcaRuntimeService, selector: string): Bot {
  runtime.bots.assertEnabled()
  const bots = runtime.bots.list()
  const key = selector.toLowerCase()
  const bot =
    bots.find((entry) => entry.id === selector) ??
    bots.find((entry) => entry.name.toLowerCase() === key)
  if (!bot) {
    throw new InvalidArgumentError(`No bot named ${selector}`)
  }
  return bot
}
