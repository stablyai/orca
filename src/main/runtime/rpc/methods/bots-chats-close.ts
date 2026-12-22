import { BotChatCloseParams } from '../../../../shared/rpc-contract/agent-chat-close-params'
import { closeFinishedBotChat } from '../../agent-conversations/agent-chat-close'
import { defineMethod, notShared } from '../core'

export const BOT_CHATS_CLOSE_METHOD = defineMethod({
  name: 'bots.chats.close',
  ...notShared('workspace'),
  params: BotChatCloseParams,
  handler: (params, context) => closeFinishedBotChat(context, params)
})
