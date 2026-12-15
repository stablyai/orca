// The chat a `bots.chats.<verb> <chat-id>` names: the bot by --bot or the calling chat's, then its chat.
import type { Bot } from '../../../../shared/bot-types'
import { BOT_CHAT_ID_PREFIX } from '../../../../shared/bots/bot-chat-row'
import { quotePosixDoubleQuotedUnlessPlain } from '../../../../shared/shell/launch/shell-argument-quoting'
import { LOOK_AROUND_REFUSAL } from '../../../bots/bot-look-around-policy'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { InvalidArgumentError, type RpcContext } from '../core'
import { namedOrCallerBot } from './bots-caller-bot'
import { botChatForOpen } from './bots-chat-reach'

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

/** One of a bot's chats, open or closed, for a command that changes it; a look-around run is refused. */
export async function botChatTarget(
  params: { bot?: string; botId?: string; callerSessionId?: string; chatId: string },
  context: Pick<RpcContext, 'runtime' | 'pairedDeviceId'>
): Promise<{ bot: Bot; chatId: string; sessionId: string; title: string | null }> {
  const { runtime } = context
  const { bot, caller } = params.bot
    ? { bot: botNamed(runtime, params.bot), caller: undefined }
    : namedOrCallerBot(params, context)
  // A look-around run only reads; these change the owner's workspace.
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
