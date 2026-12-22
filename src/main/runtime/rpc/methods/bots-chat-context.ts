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
import { defineMethod, InvalidArgumentError, notShared } from '../core'
import { namedOrCallerBot } from './bots-caller-bot'
import { botChatForOpen } from './bots-chat-reach'
import { callerBotChat } from './bots-chats'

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
    const { bot, caller } = namedOrCallerBot(params, context)
    // A look-around run only reads.
    if (params.scope && caller && runtime.lookAround?.botOfLook(caller)) {
      throw new InvalidArgumentError(LOOK_AROUND_REFUSAL)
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
      } else {
        const own = caller ? await callerBotChat(runtime, bot, caller) : null
        if (!own) {
          throw new InvalidArgumentError(
            `Pass --chat <id> or --bot-default, or run this from one of ${bot.name}'s chats. ${listed}`
          )
        }
        chatId = own.id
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
