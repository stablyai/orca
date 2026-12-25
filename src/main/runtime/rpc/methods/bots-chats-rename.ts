// `bots.chats.rename`: a bot names one of its chats, as the owner's Rename does, so tabs, the chat
// list and phones show the new title.
import { BotChatRename } from '../../../../shared/rpc-contract/bots-params'
import { requireStructuredHost } from '../../../bots/hosts/bot-structured-host'
import { defineLayoutWriteMethod } from '../layout-write-method'
import { notShared } from '../core'
import { botChatTarget } from './bots-chat-target'

export const BOT_CHATS_RENAME_METHOD = defineLayoutWriteMethod({
  name: 'bots.chats.rename',
  ...notShared('workspace'),
  params: BotChatRename,
  handler: async (params, context) => {
    const { bot, chatId, sessionId } = await botChatTarget(params, context)
    const host = await requireStructuredHost(context.runtime)
    const result = await host.setUserConversationName(sessionId, params.title, 'rename')
    if (!result) {
      throw new Error('agent_session_identity_required')
    }
    return { bot: bot.name, chatId, sessionId, title: result.name, applied: result.applied }
  }
})
