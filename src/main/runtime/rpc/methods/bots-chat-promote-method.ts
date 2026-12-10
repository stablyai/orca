import { BotChatPromote } from '../../../../shared/rpc-contract/bots-params'
import { BOT_CHAT_ID_PREFIX } from '../../../../shared/bots/bot-chat-row'
import { runtimeBotChats } from '../../../bots/bot-chat-session'
import { botChatTakingMailNow } from './bots-chat-reach'
import { newHomeChatOf } from './bots-caller-home'
import { botShareScopeOf } from '../../../bots/team-share/bot-share-chats'
import { createChatOrcaSessionIdResolver } from '../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import { namedOrCallerBot } from './bots-caller-bot'
import { defineMethod, InvalidArgumentError, notShared } from '../core'

/** Makes an existing chat the owner's Home Chat; a teammate's Home is not in this patch. */
export const BOT_CHAT_PROMOTE_METHOD = defineMethod({
  name: 'bots.chat.promote',
  ...notShared('workspace'),
  params: BotChatPromote,
  handler: async (params, context) => {
    const { runtime } = context
    runtime.bots.assertEnabled()
    const { bot, caller, callerBot } = namedOrCallerBot(params, context)
    const of = newHomeChatOf(
      {
        scope: botShareScopeOf(context),
        bot,
        caller,
        callerBot,
        rootOf: createChatOrcaSessionIdResolver()
      },
      'make another chat its Home Chat'
    )
    if (of !== 'owner') {
      throw new InvalidArgumentError('A teammate’s Home Chat is not part of this change.')
    }
    const raw = params.sessionId.trim()
    const chatId = raw.startsWith(BOT_CHAT_ID_PREFIX) ? raw.slice(BOT_CHAT_ID_PREFIX.length) : raw
    // The id `orca bot chats` prints is a /clear root; the lock recheck resolves the live session.
    return {
      sessionId: await runtimeBotChats(runtime).promote(
        bot.id,
        chatId,
        callerBot?.id === bot.id ? (caller ?? null) : null,
        (freshBot, sessionId) => botChatTakingMailNow(runtime, freshBot, sessionId)
      )
    }
  }
})
