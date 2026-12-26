import { BOTS_CHAT_TREE_CONNECTOR_ORIGINS_CAPABILITY } from '../../../../../../shared/bot-runtime-capabilities'
import {
  botOwnChatTree,
  type BotChatOrigin,
  type BotChatTreeChat
} from '../../../../../../shared/bots/chat-tree/bot-chat-tree'
import {
  botChatPinChange,
  withBotChatPins
} from '../../../../../../shared/bots/chats/bot-chat-pins'
import type { BotHomeOf } from '../../../../../../shared/bots/chats/bot-home-of'
import {
  SHARE_BY_BOT,
  SHARE_SCOPED
} from '../../../../../../shared/bots/sharing/bot-share-rpc-methods'
import {
  BotChatAdoptContinuedHome,
  BotChatPin,
  BotChatSearch,
  BotChatsOwn,
  BotChatTreeRead
} from '../../../../../../shared/rpc-contract/bots-params'
import {
  readSharedBotChatTreeParts,
  runtimeBotChatTreeHost,
  type BotChatTreeParts
} from '../../../../../bots/chat-tree/bot-chat-tree-host'
import { readBotOwnWork } from '../../../../../bots/chats/bot-own-chat-panes'
import {
  runtimeBotChatSearchHost,
  searchBotChats
} from '../../../../../bots/chats/bot-chat-search-host'
import { runtimeBotChats } from '../../../../../bots/chats/bot-chat-session'
import { defineMethod, InvalidArgumentError, notShared } from '../../../core'
import {
  actingTeammateOf,
  botChatsOfPerson,
  botShareScopeOf,
  withBotChatPeople
} from '../../../../../bots/team-share/bot-share-chats'
import {
  botShareScopedView,
  hostOwnerName
} from '../../../../../bots/team-share/bot-share-scoped-view'
import {
  botChatTreeForViewer,
  hostChatId,
  type BotChatTreeViewer
} from '../../../../../bots/chat-tree/bot-chat-tree-viewer'
import type { RpcContext } from '../../../core'
import type { BotChatHostWork } from '../../../../../bots/team-share/bot-share-chats'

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

/** Whose pins a call reads and moves: the person who acts, whichever list they view. */
function pinPersonOf(context: Pick<RpcContext, 'callerScope'>): BotHomeOf {
  const teammate = actingTeammateOf(context)
  return teammate ? { accountId: teammate.accountId } : 'owner'
}

/** Whether the list the caller reads offers Pin on this chat. */
async function offersPin(context: RpcContext, botId: string, chatId: string): Promise<boolean> {
  const bot = context.runtime.bots.list().find((entry) => entry.id === botId)
  const { tree } = await readSharedBotChatTreeParts(context.runtime, { botId })
  const viewer = { ...chatTreeViewerOf(context), bot: bot ?? {} }
  const listed = botOwnChatTree(botChatTreeForViewer(tree, viewer, { page: false }))
  return withBotChatPins(listed, bot, pinPersonOf(context)).chats.some(
    (chat) => chat.chatId === chatId && chat.pinned !== undefined
  )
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
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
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
      const parts = await readSharedBotChatTreeParts(runtime, read)
      const view = botChatTreeForViewer(parts.tree, viewer, { page: params.chatId !== undefined })
      return botChatOriginsForClient(
        withBotChatPins(
          withBotChatPeople(runtime, bot, view, viewer.person, hostWorkOf(parts)),
          bot,
          pinPersonOf(context)
        ),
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
    callers: { phone: 'execution-host', teammate: { class: 'filtered', hostWindow: 'none' } },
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
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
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
      const found = withBotChatPeople(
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
      )
      return botChatOriginsForClient(withBotChatPins(found, bot, pinPersonOf(context)), context)
    }
  }),
  defineMethod({
    name: 'bots.chats.pin',
    permission: 'workspace',
    share: SHARE_BY_BOT,
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: BotChatPin,
    handler: async ({ botId, chatId, pinned }, context) => {
      const { bots } = context.runtime
      bots.assertEnabled()
      // Unpinning needs no chat, so a pin left by one that is gone can always go.
      if (pinned && !(await offersPin(context, botId, chatId))) {
        throw new InvalidArgumentError('No such chat.')
      }
      await bots.update(botId, (bot) => botChatPinChange(bot, pinPersonOf(context), chatId, pinned))
      return { pinned }
    }
  }),
  defineMethod({
    name: 'bots.chats.adoptContinuedHome',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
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
