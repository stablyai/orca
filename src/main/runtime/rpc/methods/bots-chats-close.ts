// `bots.chats.close`: `orca bot chats close`, one call for one or many of a bot's chats.
import type { BotChatCloseOutcome } from '../../../../shared/bots/bot-chat-row'
import { BOT_CHAT_ID_PREFIX } from '../../../../shared/bots/bot-chat-row'
import { BotChatClose } from '../../../../shared/rpc-contract/bots-params'
import { closeBotChatOnRequest } from '../../../bots/bot-chat-close-request'
import { LOOK_AROUND_REFUSAL } from '../../../bots/bot-look-around-policy'
import { botOfSession } from '../../../bots/bot-session-tabs'
import { isAgentRpcCaller } from '../callers/rpc-caller-identity'
import { defineMethod, InvalidArgumentError, notShared } from '../core'
import { botNamed, namedOrCallerBot } from './bots-caller-bot'

/** Ends some of a bot's side chats: each keeps its history, takes no mail and leaves the list. */
export const BOT_CHATS_CLOSE_METHOD = defineMethod({
  name: 'bots.chats.close',
  ...notShared('workspace'),
  params: BotChatClose,
  handler: async (params, context) => {
    const { runtime } = context
    const { bot, caller } = params.bot
      ? { bot: botNamed(runtime, params.bot), caller: undefined }
      : namedOrCallerBot(params, context)
    const asking =
      caller ?? (context.pairedDeviceId === undefined ? params.callerSessionId : undefined)
    // An agent caller closes only its own bot's chats; the owner (desktop, or a CLI with no
    // calling chat) may name any bot, as with `bot chats open`.
    const callerBot =
      caller !== undefined
        ? botOfSession(runtime.bots, caller)
        : asking
          ? botOfSession(runtime.bots, asking)
          : null
    if (isAgentRpcCaller(context.caller) && callerBot && callerBot.id !== bot.id) {
      throw new InvalidArgumentError(
        `A bot can only close its own chats. ${callerBot.name} cannot close ${bot.name}'s chats.`
      )
    }
    if (asking && runtime.lookAround?.botOfLook(asking)) {
      throw new InvalidArgumentError(LOOK_AROUND_REFUSAL)
    }
    const chats: BotChatCloseOutcome[] = []
    for (const raw of new Set(params.chatIds.map((id) => id.trim()))) {
      const chatId = raw.startsWith(BOT_CHAT_ID_PREFIX) ? raw.slice(BOT_CHAT_ID_PREFIX.length) : raw
      // One at a time: each close takes the session lane and may hand Runs to the Home Chat.
      chats.push(
        await closeBotChatOnRequest(runtime, bot, chatId, asking ?? null, params.force ?? false)
      )
    }
    return { bot: bot.name, chats }
  }
})
