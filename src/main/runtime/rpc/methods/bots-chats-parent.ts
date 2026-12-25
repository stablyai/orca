// `bots.chats.setParent`: nests one of a bot's chats under another chat of the same bot, or moves it back to top level.
import { BotChatSetParent } from '../../../../shared/rpc-contract/bots-params'
import { LOOK_AROUND_REFUSAL } from '../../../bots/bot-look-around-policy'
import { setBotChatParentOnRequest } from '../../../bots/bot-chat-parent'
import { defineMethod, InvalidArgumentError, notShared } from '../core'
import { botNamed, namedOrCallerBot } from './bots-caller-bot'

export const BOT_CHATS_SET_PARENT_METHOD = defineMethod({
  name: 'bots.chats.setParent',
  ...notShared('workspace'),
  params: BotChatSetParent,
  handler: async (params, context) => {
    const { runtime } = context
    runtime.bots.assertEnabled()
    const { bot, caller } = params.bot
      ? { bot: botNamed(runtime, params.bot), caller: undefined }
      : namedOrCallerBot(params, context)
    const asking =
      caller ?? (context.pairedDeviceId === undefined ? params.callerSessionId : undefined)
    if (asking && runtime.lookAround?.botOfLook(asking)) {
      throw new InvalidArgumentError(LOOK_AROUND_REFUSAL)
    }
    return setBotChatParentOnRequest(runtime, bot, params.chatId, params.parentChatId)
  }
})
