// `bots.chat.close`: stop one of a bot's chats and take it off its tab bar and chat list.
import { BOT_CHAT_ID_PREFIX } from '../../../../shared/bots/bot-chat-row'
import { BotChatClose } from '../../../../shared/rpc-contract/bots-params'
import { closeBotChat } from '../../../bots/bot-chat-close'
import { LOOK_AROUND_REFUSAL } from '../../../bots/bot-look-around-policy'
import { defineMethod, InvalidArgumentError, notShared } from '../core'
import { botNamed } from './bots-chat-agent'
import { namedOrCallerBot } from './bots-caller-bot'

const BOT_CHAT_CLOSE_METHOD = defineMethod({
  name: 'bots.chat.close',
  ...notShared('workspace'),
  params: BotChatClose,
  handler: async (params, context) => {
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
    const outcome = await closeBotChat(runtime, bot, chatId, {
      ...(asking ? { callerSessionId: asking } : {}),
      ...(params.force === true ? { force: true } : {})
    })
    if (!outcome.ok) {
      throw new InvalidArgumentError(
        `${outcome.message} \`orca bot chats --bot ${bot.name}\` lists the open chats.`
      )
    }
    return { bot: bot.name, chatId, title: outcome.title, closed: true as const }
  }
})

export const BOT_CHAT_CLOSE_METHODS = [BOT_CHAT_CLOSE_METHOD]
