// `bots.chats.context`: what a bot's chat hears of its other chats and work each turn, read or set
// from the owner's Orca or by the bot itself when its owner asks in the chat.
import {
  type BotChatContextResult,
  botChatContextScope,
  botChatOwnContextScope,
  withBotChatContext
} from '../../../../shared/bots/bot-chat-context'
import { BOT_CHAT_ID_PREFIX } from '../../../../shared/bots/bot-chat-row'
import { BotChatContextParams } from '../../../../shared/rpc-contract/bots-params'
import { quotePosixDoubleQuotedUnlessPlain } from '../../../../shared/shell/launch/shell-argument-quoting'
import type { Bot } from '../../../../shared/bot-types'
import { LOOK_AROUND_REFUSAL } from '../../../bots/bot-look-around-policy'
import { chatRoot } from '../../../bots/bot-unanswered-question-note'
import { readBotConversationActsFor } from '../../../bots/bot-conversation-acts-for'
import { botTurnAudienceOf } from '../../../bots/bot-turn-audience'
import { isAgentRpcCaller } from '../callers/rpc-caller-identity'
import { defineMethod, InvalidArgumentError, notShared } from '../core'
import { namedOrCallerBot } from './bots-caller-bot'
import { botChatForOpen } from './bots-chat-reach'

function view(bot: Bot, chatId: string | null): BotChatContextResult {
  return {
    bot: bot.name,
    botDefault: bot.chatContext?.default ?? 'all',
    ...(chatId
      ? {
          chat: {
            id: chatId,
            scope: botChatContextScope(bot.chatContext, chatId),
            own: botChatOwnContextScope(bot.chatContext, chatId)
          }
        }
      : {})
  }
}

export const BOT_CHAT_CONTEXT_METHOD = defineMethod({
  name: 'bots.chats.context',
  ...notShared('workspace'),
  params: BotChatContextParams,
  handler: async (params, context): Promise<BotChatContextResult> => {
    const { runtime } = context
    const { bot, caller, callerBot } = namedOrCallerBot(params, context)
    // A look-around run only reads.
    if (params.scope && caller && runtime.lookAround?.botOfLook(caller)) {
      throw new InvalidArgumentError(LOOK_AROUND_REFUSAL)
    }
    // An agent changes only its own bot's, from a chat that is its owner's.
    if (params.scope && isAgentRpcCaller(context.caller)) {
      const ownerChat =
        caller &&
        botTurnAudienceOf(readBotConversationActsFor(runtime, chatRoot(caller))?.actsFor).kind ===
          'owner'
      if (callerBot?.id !== bot.id || !ownerChat) {
        throw new InvalidArgumentError(
          "Only your owner changes what your chats hear, from one of your owner's chats or in Orca."
        )
      }
    }
    const listed = `\`orca bot chats --bot ${quotePosixDoubleQuotedUnlessPlain(bot.name)}\` lists them.`
    let chatId: string | null = null
    if (!params.botDefault) {
      const raw = params.chatId?.trim()
      if (raw) {
        const id = raw.startsWith(BOT_CHAT_ID_PREFIX) ? raw.slice(BOT_CHAT_ID_PREFIX.length) : raw
        const chat = await botChatForOpen(runtime, bot, id)
        if (!chat) {
          throw new InvalidArgumentError(`${bot.name} has no chat ${id}. ${listed}`)
        }
        chatId = chatRoot(chat.sessionId)
      } else if (caller && callerBot?.id === bot.id) {
        // Any of its chats, its Home Chat included: the one the turn runs in.
        chatId = chatRoot(caller)
      } else {
        throw new InvalidArgumentError(
          `Pass --chat <id> or --bot-default, or run this from one of ${bot.name}'s chats. ${listed}`
        )
      }
    }
    if (!params.scope) {
      return view(bot, chatId)
    }
    const scope = params.scope === 'default' ? null : params.scope
    const target = chatId
    const saved = await runtime.bots.update(bot.id, (current) => ({
      chatContext: withBotChatContext(
        current.chatContext,
        target ? { chatId: target, scope } : { default: scope }
      )
    }))
    return view(saved, chatId)
  }
})
