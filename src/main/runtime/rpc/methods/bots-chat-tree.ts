import {
  BotChatSearch,
  BotChatsOwn,
  BotChatTreeRead
} from '../../../../shared/rpc-contract/bots-params'
import { readSharedBotChatTree, runtimeBotChatTreeHost } from '../../../bots/bot-chat-tree-host'
import { readBotOwnChatPanes } from '../../../bots/bot-own-chat-panes'
import { runtimeBotChatSearchHost, searchBotChats } from '../../../bots/bot-chat-search-host'
import { defineMethod } from '../core'

export const BOT_CHAT_TREE_METHODS = [
  defineMethod({
    name: 'bots.chatTree',
    permission: 'workspace',
    params: BotChatTreeRead,
    handler: async (params, { runtime }) => {
      runtime.bots.assertEnabled()
      return readSharedBotChatTree(runtime, params)
    }
  }),
  // Each bot's own side chats, pane and title, so its row's line says what any of them is doing.
  // A host that can't tell refuses rather than answer none: a client treats none as none of the
  // person's, and would keep a chat of theirs from going unread.
  defineMethod({
    name: 'bots.chats.own',
    permission: 'workspace',
    params: BotChatsOwn,
    handler: async (params, { runtime }) => {
      runtime.bots.assertEnabled()
      return {
        chats: await readBotOwnChatPanes(runtimeBotChatTreeHost(runtime), params.botIds)
      }
    }
  }),
  defineMethod({
    name: 'bots.chats.search',
    permission: 'workspace',
    params: BotChatSearch,
    handler: (params, { runtime }) => {
      runtime.bots.assertEnabled()
      return searchBotChats(runtimeBotChatSearchHost(runtime), params)
    }
  })
]
