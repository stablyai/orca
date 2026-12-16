import { BOT_CHAT_ID_PREFIX } from '../../../../shared/bots/bot-chat-row'
import { BotChatDelete } from '../../../../shared/rpc-contract/bots-params'
import { botOfToken } from '../../../bots/bot-of-caller'
import { deleteOrcaChat } from '../../../native-chat/chat-deletion/orca-chat-delete'
import { defineMethod, InvalidArgumentError, notShared } from '../core'

export const BOT_CHAT_DELETE_METHOD = defineMethod({
  name: 'bots.chats.delete',
  ...notShared('workspace'),
  params: BotChatDelete,
  handler: async ({ botToken, callerSessionId, chatId }, context) => {
    const { runtime, pairedDeviceId } = context
    runtime.bots.assertEnabled()
    const caller = botOfToken(runtime, botToken, pairedDeviceId)
    if (
      context.caller?.kind !== 'local-cli' ||
      context.plugin ||
      context.callerScope?.kind === 'bot-share' ||
      caller.kind !== 'bot' ||
      caller.bot.allowChatDeletion !== true
    ) {
      throw new InvalidArgumentError('Run this from a bot whose owner has allowed chat deletion.')
    }
    const id = chatId.startsWith(BOT_CHAT_ID_PREFIX)
      ? chatId.slice(BOT_CHAT_ID_PREFIX.length)
      : chatId
    const result = await deleteOrcaChat(runtime, id, {
      botId: caller.bot.id,
      botToken,
      callerSessionId
    })
    if (result.outcome !== 'deleted') {
      throw new InvalidArgumentError(
        'Only an inactive side chat of this bot with no outstanding work can be deleted.'
      )
    }
    return { chatId: id }
  }
})
