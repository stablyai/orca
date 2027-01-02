// `bots.chats.search`: every chat and worker of a bot, matched on its host. Names come from one chats-tree
// read; conversation text comes from the host's session search index when the owner turned it on.
import type {
  BotChatTreeChat,
  BotChatTreeWorker
} from '../../../shared/bots/chat-tree/bot-chat-tree'
import { orderBotChats } from '../../../shared/bots/chat-tree/bot-chat-tree'
import {
  botChatTreeForViewer,
  viewerChatId,
  type BotChatTreeViewer
} from '../chat-tree/bot-chat-tree-viewer'
import {
  botChatTreeDispatchWorker,
  type BotChatTreePlaced
} from '../../../shared/bots/chat-tree/bot-chat-tree-model'
import {
  BOT_CHAT_SEARCH_LIMIT,
  matchBotChats,
  botChatItemMatcher,
  type BotChatItem,
  type BotChatSearchResult,
  type BotChatSearchWorker
} from '../../../shared/bots/chats/bot-chat-search'
import type { BotSearchFolds } from '#shared/bots/sidebar/bot-sidebar-search'
import type { Bot } from '../../../shared/bot-types'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import type { FolderWorkspace } from '../../../shared/folder-workspaces/folder-workspace-types'
import type { OrchestrationSessionWorker } from '../../../shared/orchestration-session-workers'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import type { BotChatSearchParams } from '../../../shared/rpc-contract/bots-params'
import { searchSessionService } from '../../ai-vault-search/session-search-service-registry'
import { sessionSearchPolicy } from '../../ai-vault-search/session-search-policy'
import { searchWithStructuredOwners } from '../../ai-vault/structured-sessions/structured-session-ownership'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { ChatHostRuntime } from '../../runtime/session-tabs/chat/structured-chat-host-contract'
import { SESSION_SEARCH_LIMIT_MAX } from '../../../shared/ai-vault/search/ai-vault-search-limit'
import {
  readBotChatTreeParts,
  readSharedBotChatTreeParts,
  runtimeBotChatTreeHost,
  type BotChatTreeHost,
  type BotChatTreeParts
} from '../chat-tree/bot-chat-tree-host'

export type BotChatSearchHost = BotChatTreeHost & {
  /** The bot's chats-tree read the search matches against. */
  treeParts: (botId: string) => Promise<BotChatTreeParts>
  /** Native chats whose conversation text matches, from the session search index; [] when it is off. */
  contentMatches: (bot: Bot, query: string) => Promise<readonly string[]>
  /** Every item the bot owns, open or closed. */
  chatItems: (botId: string) => Promise<readonly BotChatItem[]>
}

/** Items by the chat that lists them: a group room session's sit under Home Chat, as its workers do. */
function itemsByListedChat(
  items: readonly BotChatItem[],
  chats: readonly BotChatTreeChat[]
): Map<string, BotChatItem[]> {
  const home = chats.find((chat) => chat.origin === 'home' && !chat.closed)?.chatId
  const byChat = new Map<string, BotChatItem[]>()
  for (const item of items) {
    const chatId = home !== undefined && isBotGroupMemberSession(item.chatId) ? home : item.chatId
    const own = byChat.get(chatId)
    if (own) {
      own.push(item)
    } else {
      byChat.set(chatId, [item])
    }
  }
  return byChat
}

/** A typing burst searches at each pause; the tree read behind it is the costly part, so one serves this long. */
export const BOT_CHAT_SEARCH_TREE_REUSE_MS = 5_000

/** Reuses each bot's tree read for the searches within `BOT_CHAT_SEARCH_TREE_REUSE_MS`; a failed read isn't kept. */
export function recentBotChatTreeParts(
  read: (botId: string) => Promise<BotChatTreeParts>
): (botId: string) => Promise<BotChatTreeParts> {
  const recent = new Map<string, { at: number; parts: Promise<BotChatTreeParts> }>()
  return (botId) => {
    const now = Date.now()
    for (const [id, entry] of recent) {
      if (now - entry.at > BOT_CHAT_SEARCH_TREE_REUSE_MS) {
        recent.delete(id)
      }
    }
    const kept = recent.get(botId)
    if (kept) {
      return kept.parts
    }
    const entry = { at: now, parts: read(botId) }
    recent.set(botId, entry)
    entry.parts.catch(() => {
      if (recent.get(botId) === entry) {
        recent.delete(botId)
      }
    })
    return entry.parts
  }
}

type BotChatSearchIndex = {
  chats: BotChatTreeChat[]
  byId: ReadonlyMap<string, BotChatTreeChat>
  /** The worker rows the tree drew, by key. */
  shown: ReadonlyMap<string, BotChatTreeWorker>
  workers: BotChatSearchWorker[]
  placedByKey: ReadonlyMap<string, BotChatTreePlaced>
  rootOf: (sessionId: string) => string
  folds: BotSearchFolds
}

const indexes = new WeakMap<BotChatTreeParts, Map<string, BotChatSearchIndex>>()

/** What a search matches against, built once per tree read and viewer so a typing burst's searches
 *  share it. The tree as its reader reads it: their own Home is "Home", anyone else's by name. */
function searchIndexOf(parts: BotChatTreeParts, viewer: BotChatTreeViewer): BotChatSearchIndex {
  const viewerKey =
    viewer.person === 'owner'
      ? `owner:${!!viewer.teammateReads}`
      : `account:${viewer.person.accountId}`
  const byViewer = indexes.get(parts) ?? new Map<string, BotChatSearchIndex>()
  indexes.set(parts, byViewer)
  const kept = byViewer.get(viewerKey)
  if (kept) {
    return kept
  }
  const { placed, workerChats, rootOf } = parts
  const tree = botChatTreeForViewer(parts.tree, viewer, { page: false })
  const chats = orderBotChats(tree.chats)
  const byId = new Map(chats.map((chat) => [chat.chatId, chat]))
  const hiddenById = new Map(workerChats.map((chat) => [chat.chatId, chat]))
  const shown = new Map(
    chats.flatMap((chat) => [...chat.running, ...chat.finished].map((w) => [w.key, w] as const))
  )
  // When one hidden worker chat took several Dispatches from the same parent, attach its chat facts
  // only to the newest Dispatch so a title/transcript hit doesn't repeat the same chat.
  const newestByParentWorker = new Map<string, { id: string; at: number }>()
  for (const entry of placed) {
    const workerChatId = entry.dispatch.workerSessionId
      ? rootOf(entry.dispatch.workerSessionId)
      : null
    if (!workerChatId || workerChatId === entry.chatId || byId.has(workerChatId)) {
      continue
    }
    if (!hiddenById.has(workerChatId)) {
      continue
    }
    const pairKey = `${entry.chatId}\0${workerChatId}`
    const prev = newestByParentWorker.get(pairKey)
    if (
      !prev ||
      entry.dispatch.at > prev.at ||
      (entry.dispatch.at === prev.at && entry.dispatch.id > prev.id)
    ) {
      newestByParentWorker.set(pairKey, { id: entry.dispatch.id, at: entry.dispatch.at })
    }
  }
  // Every placed Dispatch by its Task's title (plus its omitted worker chat when the tree hid it),
  // plus the rows the tree drew that no Dispatch places.
  const workers: BotChatSearchWorker[] = [
    ...placed.map((entry) => {
      const workerChatId = entry.dispatch.workerSessionId
        ? rootOf(entry.dispatch.workerSessionId)
        : null
      const workerChat =
        workerChatId &&
        newestByParentWorker.get(`${entry.chatId}\0${workerChatId}`)?.id === entry.dispatch.id
          ? hiddenById.get(workerChatId)
          : undefined
      return {
        key: `worker:${entry.dispatch.id}`,
        chatId: viewerChatId(entry.chatId, viewer.person),
        title: entry.dispatch.title ?? shown.get(`worker:${entry.dispatch.id}`)?.title ?? '',
        ...(workerChat ? { workerChat } : {})
      }
    }),
    ...chats.flatMap((chat) =>
      [...chat.running, ...chat.finished]
        .filter((worker) => !worker.key.startsWith('worker:'))
        .map((worker) => ({ key: worker.key, chatId: chat.chatId, title: worker.title }))
    )
  ]
  const index: BotChatSearchIndex = {
    chats,
    byId,
    shown,
    workers,
    placedByKey: new Map(placed.map((entry) => [`worker:${entry.dispatch.id}`, entry])),
    rootOf,
    folds: new Map()
  }
  byViewer.set(viewerKey, index)
  return index
}

export async function searchBotChats(
  host: Pick<
    BotChatSearchHost,
    'bots' | 'treeParts' | 'contentMatches' | 'dispatchWorkers' | 'chatItems'
  >,
  params: BotChatSearchParams,
  /** `bot`: as its reader reads its people's names; absent, as it is saved. */
  viewer: Omit<BotChatTreeViewer, 'bot'> & Partial<Pick<BotChatTreeViewer, 'bot'>> = {
    person: 'owner'
  },
  /** Narrows the chats searched, before the limit counts them. */
  keep: (chats: BotChatTreeChat[]) => BotChatTreeChat[] = (chats) => chats
): Promise<BotChatSearchResult> {
  const bot = host.bots().find((entry) => entry.id === params.botId)
  if (!bot) {
    throw new Error('bot_not_found')
  }
  // Item titles are the owner's: a teammate's search never matches them.
  const ownerSearch = viewer.person === 'owner' && !viewer.teammateReads
  const [parts, content, items] = await Promise.all([
    host.treeParts(bot.id),
    host.contentMatches(bot, params.query).catch(() => []),
    ownerSearch ? host.chatItems(bot.id).catch(() => []) : []
  ])
  const { chats, byId, shown, workers, placedByKey, rootOf, folds } = searchIndexOf(parts, {
    bot,
    ...viewer
  })
  const itemsOfChat = itemsByListedChat(items, chats)
  const searched = keep(chats).map((chat) => {
    const own = itemsOfChat.get(chat.chatId)
    return own ? { ...chat, items: own } : chat
  })
  const { matches, more } = await matchBotChats(searched, workers, params.query, {
    limit: params.limit ?? BOT_CHAT_SEARCH_LIMIT,
    contentChatIds: new Set(content.map(rootOf)),
    folds
  })

  // Matching workers the tree didn't draw (older finished ones) are read here, and only those.
  const missing = matches.flatMap((match) =>
    (match.workerKeys ?? []).filter((key) => !shown.has(key))
  )
  const records: readonly OrchestrationSessionWorker[] = await host
    .dispatchWorkers(missing.flatMap((key) => placedByKey.get(key)?.dispatch.id ?? []))
    .catch(() => [])
  const recordById = new Map(records.map((record) => [record.dispatchId, record]))
  const rowOf = (key: string): BotChatTreeWorker | null => {
    const entry = placedByKey.get(key)
    return (
      shown.get(key) ??
      (entry ? botChatTreeDispatchWorker(entry, recordById.get(entry.dispatch.id)) : null)
    )
  }
  const matchedItemOf = botChatItemMatcher(params.query, folds)
  return {
    chats: matches.flatMap((match) => {
      const listed = byId.get(match.chatId)
      const item = matchedItemOf(itemsOfChat.get(match.chatId))
      const chat =
        listed && item
          ? {
              ...listed,
              matchedItem: { number: item.number, title: item.title, status: item.status }
            }
          : listed
      if (!chat || !match.workerKeys) {
        return chat ? [chat] : []
      }
      const rows = match.workerKeys.flatMap((key) => rowOf(key) ?? [])
      const live = (row: BotChatTreeWorker) => row.state !== 'done' && row.state !== 'failed'
      const running = rows.filter(live)
      const finished = rows.filter((row) => !live(row))
      // A worker match lists only those workers, and counts only them: no Show more it can't fill.
      return [
        {
          ...chat,
          running,
          runningTotal: running.length,
          finished,
          finishedTotal: finished.length,
          failedTotal: finished.filter((row) => row.state === 'failed').length
        }
      ]
    }),
    matches,
    more
  }
}

/** The bot home's native chats whose text matches, searched in the home's folder; none while the index is off. */
export async function indexedChatMatches(
  runtime: ChatHostRuntime & {
    listFolderWorkspaces: () => readonly Pick<FolderWorkspace, 'id' | 'folderPath'>[]
  },
  bot: Bot,
  query: string
): Promise<string[]> {
  // Off means not even asked: asking starts the index child process.
  if (!sessionSearchPolicy().enabled) {
    return []
  }
  const home = runtime.listFolderWorkspaces().find((folder) => folder.id === bot.folderWorkspaceId)
  if (!home) {
    return []
  }
  const workspaceId = folderWorkspaceKey(home.id)
  const response = await searchWithStructuredOwners(
    () =>
      searchSessionService(
        {
          query,
          // Chat names are matched by the caller, so the page is spent on message matches.
          titles: false,
          limit: SESSION_SEARCH_LIMIT_MAX,
          filters: { scopePaths: [home.folderPath] }
        },
        'ipc'
      ),
    {
      ensureHost: () => runtime.parts.chatHost.ensureStructuredAgentSessionHost(),
      opensChat: () => true
    }
  )
  return response.kind === 'results'
    ? response.hits.flatMap((hit) =>
        hit.structuredSession?.workspaceId === workspaceId ? [hit.structuredSession.sessionId] : []
      )
    : []
}

const treePartsByRuntime = new WeakMap<
  OrcaRuntimeService,
  (botId: string) => Promise<BotChatTreeParts>
>()

export function runtimeBotChatSearchHost(
  runtime: OrcaRuntimeService,
  /** A team Member, who searches their own tree. */
  member?: { accountId: string }
): BotChatSearchHost {
  let treeParts = treePartsByRuntime.get(runtime)
  if (!treeParts) {
    treeParts = recentBotChatTreeParts((botId) =>
      readBotChatTreeParts(runtimeBotChatTreeHost(runtime), { botId })
    )
    treePartsByRuntime.set(runtime, treeParts)
  }
  let own: Promise<BotChatTreeParts> | undefined
  return {
    ...runtimeBotChatTreeHost(runtime),
    treeParts: member
      ? (botId) => (own ??= readSharedBotChatTreeParts(runtime, { botId }, member))
      : treeParts,
    contentMatches: (bot, query) => indexedChatMatches(runtime, bot, query),
    chatItems: async (botId) =>
      (await runtime.parts.bots.botItems?.existingStore(false))?.chatItems(botId) ?? []
  }
}
