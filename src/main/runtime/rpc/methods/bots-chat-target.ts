// The chat a `bots.chats.<verb> <chat-id>` names: the bot by --bot or the calling chat's, then its chat.
import type { Bot } from '../../../../shared/bot-types'
import { BOT_CHAT_ID_PREFIX } from '../../../../shared/bots/bot-chat-row'
import { quotePosixDoubleQuotedUnlessPlain } from '../../../../shared/shell/launch/shell-argument-quoting'
import { LOOK_AROUND_REFUSAL } from '../../../bots/bot-look-around-policy'
import { InvalidArgumentError, type RpcContext } from '../core'
import { botNamed, namedOrCallerBot } from './bots-caller-bot'
import { botChatForOpen } from './bots-chat-reach'

/** A look-around or tidy-up run only reads. Every identity the call carries is checked: the claimed
 *  calling chat and the session the dispatcher admitted, so naming --bot or leaving out the claim
 *  doesn't skip it. A session id names a chat only on its own host. */
function refuseBackgroundRun(
  params: { callerSessionId?: string },
  context: Pick<RpcContext, 'runtime' | 'pairedDeviceId' | 'orchestrationCompatibilityEvidence'>
): void {
  if (context.pairedDeviceId !== undefined) {
    return
  }
  const { lookAround } = context.runtime
  const ids = [params.callerSessionId, context.orchestrationCompatibilityEvidence?.agentSessionId]
  if (ids.some((id) => id && (lookAround?.botOfLook(id) || lookAround?.botOfTidyUp(id)))) {
    throw new InvalidArgumentError(LOOK_AROUND_REFUSAL)
  }
}

/** One of a bot's chats, open or closed, for a command that changes it. */
export async function botChatTarget(
  params: { bot?: string; botId?: string; callerSessionId?: string; chatId: string },
  context: Pick<RpcContext, 'runtime' | 'pairedDeviceId' | 'orchestrationCompatibilityEvidence'>
): Promise<{ bot: Bot; chatId: string; sessionId: string; title: string | null }> {
  const { runtime } = context
  refuseBackgroundRun(params, context)
  const bot = params.bot ? botNamed(runtime, params.bot) : namedOrCallerBot(params, context).bot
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
