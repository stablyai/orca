// `bots.chats.organize`: the owner's sidebar organization of a bot's chats, kept on the bot's host.
import { BotChatsOrganize } from '../../../../shared/rpc-contract/bots-chat-organization-params'
import { runtimeBotChatTreeHost } from '../../../bots/bot-chat-tree-host'
import { BotChatPinRefused, setBotChatPin } from '../../../bots/bot-chat-organize'
import { defineMethod, InvalidArgumentError, notShared } from '../core'

/** Owner only: a teammate's pins would reorder and keep open the owner's chats. */
export const BOT_CHATS_ORGANIZE_METHOD = defineMethod({
  name: 'bots.chats.organize',
  ...notShared('workspace'),
  params: BotChatsOrganize,
  handler: async (params, { runtime }) => {
    runtime.bots.assertEnabled()
    const bot = runtime.bots.list().find((entry) => entry.id === params.botId)
    if (!bot) {
      throw new InvalidArgumentError('bot_not_found')
    }
    const result = await setBotChatPin(
      runtimeBotChatTreeHost(runtime),
      bot,
      params.chatId,
      params.pinned
    ).catch((error: unknown) => {
      throw error instanceof BotChatPinRefused ? new InvalidArgumentError(error.message) : error
    })
    runtime.notifyBotsChanged({ botIds: [bot.id], kinds: ['chats'] })
    return result
  }
})
