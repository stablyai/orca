// The bot and the chat of it that `bots.chats.open` and `bots.chats.close` act on.
import type { Bot } from '../../../../shared/bot-types'
import { BOT_CHAT_ID_PREFIX } from '../../../../shared/bots/bot-chat-row'
import { quotePosixDoubleQuotedUnlessPlain } from '../../../../shared/shell/launch/shell-argument-quoting'
import { LOOK_AROUND_REFUSAL } from '../../../bots/bot-look-around-policy'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { InvalidArgumentError, type RpcContext } from '../core'
import { botChatForOpen } from './bots-chat-reach'
import { namedOrCallerBot } from './bots-caller-bot'

/** A bot by id or name (any case), read from the roster alone: no bot's waits or items are built. */
function botNamed(runtime: OrcaRuntimeService, selector: string): Bot {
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

/** The named chat of the named bot (else the calling chat's bot), closed chats included. A
 *  look-around run only reads, so it is refused: each of these changes the owner's workspace. */
export async function botChatTarget(
  params: {
    botId?: string
    bot?: string
    callerSessionId?: string
    chatId: string
  },
  context: RpcContext
): Promise<{
  bot: Bot
  chatId: string
  sessionId: string
  title: string | null
}> {
  const { runtime } = context
  const { bot, caller } = params.bot
    ? { bot: botNamed(runtime, params.bot), caller: undefined }
    : namedOrCallerBot(params, context)
  const asking =
    caller ?? (context.pairedDeviceId === undefined ? params.callerSessionId : undefined)
  if (asking && runtime.lookAround?.botOfLook(asking)) {
    throw new InvalidArgumentError(LOOK_AROUND_REFUSAL)
  }
  const raw = params.chatId.trim()
  const chatId = raw.startsWith(BOT_CHAT_ID_PREFIX) ? raw.slice(BOT_CHAT_ID_PREFIX.length) : raw
  const chat = await botChatForOpen(runtime, bot, chatId)
  if (!chat) {
    throw new InvalidArgumentError(
      `${bot.name} has no chat ${chatId}. \`orca bot chats --bot ${quotePosixDoubleQuotedUnlessPlain(bot.name)} --all\` lists them.`
    )
  }
  return { bot, chatId, ...chat }
}
