import { SHARE_BY_BOT, SHARE_SCOPED } from '../../../../shared/bots/bot-share-rpc-methods'
import {
  BotChatSearch,
  BotChatsOwn,
  BotChatTreeRead
} from '../../../../shared/rpc-contract/bots-params'
import { readSharedBotChatTree, runtimeBotChatTreeHost } from '../../../bots/bot-chat-tree-host'
import { readBotOwnWork } from '../../../bots/bot-own-chat-panes'
import { runtimeBotChatSearchHost, searchBotChats } from '../../../bots/bot-chat-search-host'
import { defineMethod } from '../core'
import {
  botChatsOfPerson,
  botShareScopeOf,
  withBotChatPeople
} from '../../../bots/team-share/bot-share-chats'
import { botShareScopedView, hostOwnerName } from '../../../bots/team-share/bot-share-scoped-view'
import {
  botChatTreeForViewer,
  hostChatId,
  type BotChatTreeViewer
} from '../../../bots/bot-chat-tree-viewer'
import type { RpcContext } from '../core'
import type { BotChatHostTree } from '../../../../shared/bots/bot-chat-tree-homes'
import type { BotHomeOf } from '../../../../shared/bots/bot-home-of'

/** Each Home's person by its host chat id, as the host tree routes them. */
function whoseHomesOf(tree: BotChatHostTree): Map<string, BotHomeOf> {
  return new Map(
    tree.chats.flatMap((chat) => (chat.whoseHome ? [[chat.chatId, chat.whoseHome] as const] : []))
  )
}

/** Who reads an agent's chats: the owner, or a teammate, who reaches every chat as the owner does
 *  (teammate-rules.ts, rule 1); only Homes and read marks read differently. */
function chatTreeViewerOf(
  context: Pick<RpcContext, 'callerScope'>
): Omit<BotChatTreeViewer, 'bot'> {
  const share = botShareScopeOf(context)
  if (!share) {
    return { person: 'owner' }
  }
  // Their view of the owner's own workspace reads his tree, as a view of a teammate's reads theirs.
  return share.viewsOwnerList
    ? { person: 'owner', ownerName: hostOwnerName(), teammateReads: true }
    : { person: { accountId: share.accountId }, ownerName: hostOwnerName() }
}

export const BOT_CHAT_TREE_METHODS = [
  defineMethod({
    name: 'bots.chatTree',
    permission: 'workspace',
    share: SHARE_BY_BOT,
    params: BotChatTreeRead,
    handler: async (params, context) => {
      const { runtime } = context
      runtime.bots.assertEnabled()
      const bot = runtime.bots.list().find((entry) => entry.id === params.botId)
      const viewer = { ...chatTreeViewerOf(context), bot: bot ?? {} }
      const read =
        params.chatId === undefined
          ? params
          : { ...params, chatId: hostChatId(params.chatId, viewer.person) }
      const tree = await readSharedBotChatTree(runtime, read)
      const view = botChatTreeForViewer(tree, viewer, { page: params.chatId !== undefined })
      return withBotChatPeople(runtime, bot, view, viewer.person, whoseHomesOf(tree))
    }
  }),
  // Each bot's own side chats, pane and title, so its row's line says what any of them is doing.
  defineMethod({
    name: 'bots.chats.own',
    permission: 'workspace',
    share: SHARE_SCOPED,
    params: BotChatsOwn,
    handler: async (params, context) => {
      if (!context.runtime.bots.enabled()) {
        return { chats: [] }
      }
      const host = runtimeBotChatTreeHost(context.runtime)
      const share = botShareScopedView(context)?.['bots.chats.own']
      // Only the reader's own chats, and every piece of others' work, so status counts only theirs.
      return readBotOwnWork(host, share?.botIds ?? params.botIds, {
        reader: share?.reader ?? 'owner',
        sources: context.runtime
      })
    }
  }),
  defineMethod({
    name: 'bots.chats.search',
    permission: 'workspace',
    share: SHARE_BY_BOT,
    params: BotChatSearch,
    handler: async (params, context) => {
      context.runtime.bots.assertEnabled()
      const viewer = chatTreeViewerOf(context)
      const bot = context.runtime.bots.list().find((entry) => entry.id === params.botId)
      const host = runtimeBotChatSearchHost(context.runtime)
      // The same tree read the search makes (`recentBotChatTreeParts` keeps it), for its Homes.
      const homes = await host
        .treeParts(params.botId)
        .then((parts) => whoseHomesOf(parts.tree))
        .catch(() => new Map<string, BotHomeOf>())
      return withBotChatPeople(
        context.runtime,
        bot,
        await searchBotChats(
          host,
          params,
          viewer,
          botChatsOfPerson(context.runtime, bot, viewer.person, params.person, homes)
        ),
        viewer.person,
        homes
      )
    }
  })
]
