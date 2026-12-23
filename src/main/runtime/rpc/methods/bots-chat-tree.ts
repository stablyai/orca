import {
  applyWorkspaceChatPlacements,
  type WorkspaceChatPlacements
} from '../../../bots/bot-workspace-chat-placement'
import { BOTS_CHAT_TREE_CONNECTOR_ORIGINS_CAPABILITY } from '../../../../shared/bot-runtime-capabilities'
import type { BotChatOrigin, BotChatTreeChat } from '../../../../shared/bots/bot-chat-tree'
import { SHARE_BY_BOT, SHARE_SCOPED } from '../../../../shared/bots/bot-share-rpc-methods'
import {
  BotChatAdoptContinuedHome,
  BotChatSearch,
  BotChatsOwn,
  BotChatTreeRead
} from '../../../../shared/rpc-contract/bots-params'
import {
  readSharedBotChatTreeParts,
  runtimeBotChatTreeHost,
  type BotChatTreeParts
} from '../../../bots/bot-chat-tree-host'
import { readBotOwnWork } from '../../../bots/bot-own-chat-panes'
import { runtimeBotChatSearchHost, searchBotChats } from '../../../bots/bot-chat-search-host'
import { runtimeBotChats } from '../../../bots/bot-chat-session'
import { defineMethod, notShared } from '../core'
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
import type { BotChatHostWork } from '../../../bots/team-share/bot-share-chats'

/** Each Home's person and every Dispatch under each chat, by host chat id, as the host tree has them. */
function hostWorkOf(parts: BotChatTreeParts): BotChatHostWork {
  const dispatches = new Map<string, string[]>()
  for (const { chatId, dispatch } of parts.placed) {
    dispatches.set(chatId, [...(dispatches.get(chatId) ?? []), dispatch.id])
  }
  return {
    homes: new Map(
      parts.tree.chats.flatMap((chat) =>
        chat.whoseHome ? [[chat.chatId, chat.whoseHome] as const] : []
      )
    ),
    dispatches
  }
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

const LEGACY_CHAT_ORIGINS = new Set<BotChatOrigin>([
  'home',
  'slack',
  'linear',
  'github',
  'automation',
  'side'
])

// Remove when every supported release renders Discord/Telegram/Lark/iMessage chat origins (BOTS_CHAT_TREE_CONNECTOR_ORIGINS_CAPABILITY).
function readsConnectorOrigins(
  context: Pick<RpcContext, 'clientKind' | 'clientCapabilities'>
): boolean {
  // An in-process or local-socket caller is this build; only a negotiated client can predate it.
  return (
    context.clientKind === undefined ||
    context.clientCapabilities?.includes(BOTS_CHAT_TREE_CONNECTOR_ORIGINS_CAPABILITY) === true
  )
}

function botChatOriginsForClient<T extends { chats: BotChatTreeChat[] }>(
  result: T,
  context: Pick<RpcContext, 'clientKind' | 'clientCapabilities'>
): T {
  if (readsConnectorOrigins(context)) {
    return result
  }
  let changed = false
  const chats = result.chats.map((chat) => {
    if (LEGACY_CHAT_ORIGINS.has(chat.origin)) {
      return chat
    }
    changed = true
    return { ...chat, origin: 'side' as const }
  })
  return changed ? { ...result, chats } : result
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
      const ownsPlacement =
        params.chatId === undefined && viewer.person === 'owner' && !viewer.teammateReads && bot
      let placements: WorkspaceChatPlacements = []
      let placementUnreadable = false
      if (ownsPlacement) {
        try {
          placements = await runtime.bots.chatPlacements.read(bot.id)
        } catch (error) {
          placementUnreadable = true
          console.error(
            '[bots] placement state is unreadable; using automatic chat grouping:',
            error
          )
        }
      }
      const store = placements.length > 0 ? runtime.requireStore() : null
      const parts = await readSharedBotChatTreeParts(
        runtime,
        read,
        store
          ? { placements, instanceOf: (id) => store.getWorktreeMeta(id)?.instanceId }
          : undefined
      )
      const view = botChatTreeForViewer(parts.tree, viewer, { page: params.chatId !== undefined })
      if (ownsPlacement && placements.length > 0 && store) {
        applyWorkspaceChatPlacements(
          view,
          placements,
          parts.handedWorkspaces,
          (id) => store.getWorktreeMeta(id)?.instanceId
        )
      }
      if (placementUnreadable) {
        view.diagnostic = 'workspace_chat_placements_unreadable'
      }
      return botChatOriginsForClient(
        withBotChatPeople(runtime, bot, view, viewer.person, hostWorkOf(parts)),
        context
      )
    }
  }),
  // Each bot's own side chats, pane and title, so its row's line says what any of them is doing.
  // A host that can't tell refuses rather than answer none: a client treats none as none of the
  // person's, and would keep a chat of theirs from going unread.
  defineMethod({
    name: 'bots.chats.own',
    permission: 'workspace',
    share: SHARE_SCOPED,
    params: BotChatsOwn,
    handler: async (params, context) => {
      context.runtime.bots.assertEnabled()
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
      const work = await host
        .treeParts(params.botId)
        .then(hostWorkOf)
        .catch(() => undefined)
      return botChatOriginsForClient(
        withBotChatPeople(
          context.runtime,
          bot,
          await searchBotChats(
            host,
            params,
            viewer,
            botChatsOfPerson(context.runtime, bot, viewer.person, params.person, work)
          ),
          viewer.person,
          work
        ),
        context
      )
    }
  }),
  defineMethod({
    name: 'bots.chats.adoptContinuedHome',
    ...notShared('workspace'),
    params: BotChatAdoptContinuedHome,
    handler: async (params, context) => {
      context.runtime.bots.assertEnabled()
      const adopted = await runtimeBotChats(context.runtime).adoptContinuedHome(
        params.botId,
        'owner',
        params.replacedSessionId,
        params.nextSessionId
      )
      return { adopted }
    }
  })
]
