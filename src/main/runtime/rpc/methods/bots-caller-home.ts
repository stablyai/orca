// Whose Home Chat a call opens or resets: a teammate's share connection names theirs alone (the
// owner's on their view of his workspace); an agent
// names the Home it runs in; anyone else, the owner's. Params never choose a person.
import type { Bot } from '../../../../shared/bot-types'
import { botHomeOfSession, type BotHomeOf } from '../../../../shared/bots/bot-home-of'
import type { BotShareCallerScope } from '../callers/rpc-caller-scope'
import { SHARE_BY_BOT } from '../../../../shared/bots/bot-share-rpc-methods'
import { BotChatReset, type BotChatResetParams } from '../../../../shared/rpc-contract/bots-params'
import { runtimeBotChats } from '../../../bots/bot-chat-session'
import { botShareScopeOf } from '../../../bots/team-share/bot-share-chats'
import { createChatOrcaSessionIdResolver } from '../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import { namedOrCallerBot } from './bots-caller-bot'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../core'

export function callerHomeOf(
  scope: Pick<BotShareCallerScope, 'accountId' | 'viewsOwnerList'> | null
): BotHomeOf {
  // A teammate's view of the owner's own workspace acts in his Home, as his window does.
  return scope && !scope.viewsOwnerList ? { accountId: scope.accountId } : 'owner'
}

/** New Home Chat's person. From an agent's chat, only a Home resets, and only its own person's (by
 *  /clear root, so a continued Home still counts); any other chat is refused. */
export function newHomeChatOf(input: {
  scope: Pick<BotShareCallerScope, 'accountId' | 'viewsOwnerList'> | null
  bot: Bot
  caller: string | undefined
  callerBot: Pick<Bot, 'id'> | null
  rootOf: (sessionId: string) => string
}): BotHomeOf {
  const { scope, bot, caller, callerBot, rootOf } = input
  if (scope || !caller || !callerBot) {
    return callerHomeOf(scope)
  }
  const home = callerBot.id === bot.id ? botHomeOfSession(bot, caller, rootOf) : null
  if (!home) {
    // Another chat ending a Home Chat would cut off a conversation it isn't part of.
    throw new InvalidArgumentError('Only the bot’s own Home Chat can start a new Home Chat.')
  }
  return home
}

/** New Home Chat: from Orca, a script, or the bot's own Home Chat, whatever started its turn. */
async function newHomeChat(params: BotChatResetParams, context: RpcContext) {
  const { runtime } = context
  runtime.bots.assertEnabled()
  const { bot, caller, callerBot } = namedOrCallerBot(params, context)
  const of = newHomeChatOf({
    scope: botShareScopeOf(context),
    bot,
    caller,
    callerBot,
    rootOf: createChatOrcaSessionIdResolver()
  })
  // Its old Home's queued messages move over; requests it never read are dropped.
  const sessionId = await runtimeBotChats(runtime).reset(bot.id, of, caller)
  return { sessionId }
}

export const BOT_CHAT_RESET_METHOD = defineMethod({
  name: 'bots.chat.reset',
  permission: 'workspace',
  share: SHARE_BY_BOT,
  params: BotChatReset,
  handler: newHomeChat
})
