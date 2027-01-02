import { orchestrationReader } from '../../../../orchestration/db/reader-worker/orchestration-reader-client'
import { BOTS_CHAT_TREE_CONNECTOR_ORIGINS_CAPABILITY } from '#shared/bot-runtime-capabilities'
import type { BotChatOrigin, BotChatTreeChat } from '#shared/bots/chat-tree/bot-chat-tree'
import { SHARE_BY_BOT, SHARE_SCOPED } from '#shared/bots/sharing/bot-share-rpc-methods'
import {
  BotChatAdoptContinuedHome,
  BotChatSearch,
  BotChatsOwn,
  BotChatTreeRead
} from '#shared/rpc-contract/bots-params'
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
import { defineMethod, notShared } from '../../../core'
import {
  botChatsOfPerson,
  botShareMemberOf,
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
import type { BotOthersWork } from '#shared/bots/sharing/bot-others-work'
import type { BotChatHostWork } from '../../../../../bots/team-share/bot-share-chats'
import { withNewSharedChats } from '../../../../../bots/team-share/bot-chat-shares'
import { MEMBER_FILTERED, MEMBER_SCOPED } from '../../../callers/rpc-method-callers'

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

/** Who reads an agent's chats: the owner, or a teammate, who reaches every chat as the owner does, but
 *  for a Member (`botShareMemberOf`); only Homes and read marks read differently. */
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

/** What a Member is still listed of others' work: automations, for their status to leave out, and the
 *  chats shared with them, which aren't theirs to manage. */
function listedToMember(
  others: Readonly<Record<string, BotOthersWork>>
): Record<string, BotOthersWork> {
  const nothing = { chatIds: [], paneKeys: [], dispatchIds: [], workspaces: [] }
  return Object.fromEntries(
    Object.entries(others).map(([id, { automationIds, sharedChatIds }]) => [
      id,
      { ...nothing, automationIds, ...(sharedChatIds ? { sharedChatIds } : {}) }
    ])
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
    callers: { phone: 'execution-host', teammate: MEMBER_SCOPED },
    params: BotChatTreeRead,
    handler: async (params, context) => {
      const { runtime } = context
      runtime.parts.bots.records.assertEnabled()
      const bot = runtime.parts.bots.records.list().find((entry) => entry.id === params.botId)
      const viewer = { ...chatTreeViewerOf(context), bot: bot ?? {} }
      const read =
        params.chatId === undefined
          ? params
          : { ...params, chatId: hostChatId(params.chatId, viewer.person) }
      const parts = await readSharedBotChatTreeParts(runtime, read, botShareMemberOf(context))
      const view = botChatTreeForViewer(parts.tree, viewer, { page: params.chatId !== undefined })
      // Only enrich the owner's response. Builds are shared with search and teammate reads.
      if (!botShareScopeOf(context) && context.caller?.kind === 'desktop' && parts.records) {
        if (parts.unreadWorkerIds?.size) {
          view.workerDetailsUnavailable = true
        }
        const enrich = (worker: BotChatTreeChat['running'][number]) => {
          const record = worker.dispatchId && parts.records?.get(worker.dispatchId)
          return record
            ? {
                ...worker,
                ...(record.chatSessionId ? { chatSessionId: record.chatSessionId } : {}),
                ...(record.state === 'completed' ? { completedSuccessfully: true as const } : {})
              }
            : worker
        }
        const links = new Map<string, NonNullable<BotChatTreeChat['delegations']>>()
        const ids = view.chats.filter((c) => c.chatId && !c.closed).map((c) => c.chatId)
        if (params.chatId === undefined && ids.length) {
          const db = runtime.parts.orchestration.getOrchestrationDb()
          const rows = await orchestrationReader()
            .read(db, 'chatDelegations', ids)
            .catch((error: unknown) => {
              view.delegationsUnavailable = true
              console.warn('[bots] Could not load chat delegations', error)
              return []
            })
          for (const { source, target, at } of rows) {
            const list = links.get(source) ?? []
            list.push({ target, at })
            links.set(source, list)
          }
        }
        view.chats = view.chats.map((chat) => ({
          ...chat,
          delegations: links.get(chat.chatId),
          running: chat.running.map(enrich),
          finished: chat.finished.map(enrich)
        }))
      }
      const tree = withBotChatPeople(runtime, bot, view, viewer.person, hostWorkOf(parts))
      // Not in a look at somebody else's list, whose marks are theirs.
      const member = botShareScopeOf(context)?.viewedBy ? undefined : botShareMemberOf(context)
      return botChatOriginsForClient(
        member ? withNewSharedChats(runtime, tree, member) : tree,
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
    callers: { phone: 'execution-host', teammate: MEMBER_FILTERED },
    params: BotChatsOwn,
    handler: async (params, context) => {
      context.runtime.parts.bots.records.assertEnabled()
      const host = runtimeBotChatTreeHost(context.runtime)
      const share = botShareScopedView(context)?.['bots.chats.own']
      // Only the reader's own chats, and every piece of others' work, so status counts only theirs.
      const work = await readBotOwnWork(host, share?.botIds ?? params.botIds, {
        reader: share?.reader ?? 'owner',
        sources: context.runtime
      })
      return botShareMemberOf(context)
        ? { ...work, othersWork: listedToMember(work.othersWork) }
        : work
    }
  }),
  defineMethod({
    name: 'bots.chats.search',
    permission: 'workspace',
    share: SHARE_BY_BOT,
    callers: { phone: 'execution-host', teammate: MEMBER_SCOPED },
    params: BotChatSearch,
    handler: async (params, context) => {
      context.runtime.parts.bots.records.assertEnabled()
      const viewer = chatTreeViewerOf(context)
      const bot = context.runtime.parts.bots.records
        .list()
        .find((entry) => entry.id === params.botId)
      const host = runtimeBotChatSearchHost(context.runtime, botShareMemberOf(context))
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
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotChatAdoptContinuedHome,
    handler: async (params, context) => {
      context.runtime.parts.bots.records.assertEnabled()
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
