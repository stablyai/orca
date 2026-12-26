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
  type BotChatSearchResult,
  type BotChatSearchWorker
} from '../../../shared/bots/chats/bot-chat-search'
import type { Bot } from '../../../shared/bot-types'
import type { FolderWorkspace } from '../../../shared/folder-workspaces/folder-workspace-types'
import type { OrchestrationSessionWorker } from '../../../shared/orchestration-session-workers'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import type { BotChatSearchParams } from '../../../shared/rpc-contract/bots-params'
import { searchSessionService } from '../../ai-vault-search/session-search-service-registry'
import { sessionSearchPolicy } from '../../ai-vault-search/session-search-policy'
import { searchWithStructuredOwners } from '../../ai-vault/structured-sessions/structured-session-ownership'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { SESSION_SEARCH_LIMIT_MAX } from '../../../shared/ai-vault/search/ai-vault-search-limit'
import {
  readBotChatTreeParts,
  runtimeBotChatTreeHost,
  type BotChatTreeHost,
  type BotChatTreeParts
} from '../chat-tree/bot-chat-tree-host'

type ContentMatches = readonly string[] | 'disabled' | 'unavailable'

export type BotChatSearchHost = BotChatTreeHost & {
  /** The bot's chats-tree read the search matches against. */
  treeParts: (botId: string) => Promise<BotChatTreeParts>
  /** Native chats whose conversation text matches, or why the index couldn't be searched. */
  contentMatches: (bot: Bot, query: string) => Promise<ContentMatches>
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
  const index = {
    chats,
    byId,
    shown,
    workers,
    placedByKey: new Map(placed.map((entry) => [`worker:${entry.dispatch.id}`, entry])),
    rootOf
  }
  byViewer.set(viewerKey, index)
  return index
}

export async function searchBotChats(
  host: Pick<BotChatSearchHost, 'bots' | 'treeParts' | 'contentMatches' | 'dispatchWorkers'>,
  params: BotChatSearchParams,
  viewer: Omit<BotChatTreeViewer, 'bot'> = { person: 'owner' },
  /** Narrows the chats searched, before the limit counts them. */
  keep: (chats: BotChatTreeChat[]) => BotChatTreeChat[] = (chats) => chats
): Promise<BotChatSearchResult> {
  const bot = host.bots().find((entry) => entry.id === params.botId)
  if (!bot) {
    throw new Error('bot_not_found')
  }
  const [parts, content] = await Promise.all([
    host.treeParts(bot.id),
    host.contentMatches(bot, params.query).catch(() => 'unavailable' as const)
  ])
  const { chats, byId, shown, workers, placedByKey, rootOf } = searchIndexOf(parts, {
    ...viewer,
    bot
  })
  const { matches, more } = matchBotChats(keep(chats), workers, params.query, {
    limit: params.limit ?? BOT_CHAT_SEARCH_LIMIT,
    contentChatIds: typeof content === 'string' ? undefined : new Set(content.map(rootOf))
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
  return {
    chats: matches.flatMap((match) => {
      const chat = byId.get(match.chatId)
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
    more,
    messageSearch: typeof content === 'string' ? content : 'searched'
  }
}

/** The bot home's native chats whose text matches, searched in the home's folder. */
export async function indexedChatMatches(
  runtime: {
    listFolderWorkspaces: () => readonly Pick<FolderWorkspace, 'id' | 'folderPath'>[]
    ensureStructuredAgentSessionHost: () => Promise<unknown>
  },
  bot: Bot,
  query: string
): Promise<ContentMatches> {
  // Off means not even asked: asking starts the index child process.
  if (!sessionSearchPolicy().enabled) {
    return 'disabled'
  }
  const home = runtime.listFolderWorkspaces().find((folder) => folder.id === bot.folderWorkspaceId)
  if (!home) {
    return 'unavailable'
  }
  const workspaceId = folderWorkspaceKey(home.id)
  // The search can return hits without chat owners if the session host failed to start.
  let ownersReady = false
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
      ensureHost: async () => {
        await runtime.ensureStructuredAgentSessionHost()
        ownersReady = true
      },
      opensChat: () => true
    }
  )
  if (response.kind !== 'results') {
    return response.kind === 'unavailable' && response.reason === 'disabled'
      ? 'disabled'
      : 'unavailable'
  }
  const matches = response.hits.flatMap((hit) =>
    hit.structuredSession?.workspaceId === workspaceId ? [hit.structuredSession.sessionId] : []
  )
  return ownersReady || matches.length > 0 ? matches : 'unavailable'
}

const treePartsByRuntime = new WeakMap<
  OrcaRuntimeService,
  (botId: string) => Promise<BotChatTreeParts>
>()

export function runtimeBotChatSearchHost(runtime: OrcaRuntimeService): BotChatSearchHost {
  let treeParts = treePartsByRuntime.get(runtime)
  if (!treeParts) {
    treeParts = recentBotChatTreeParts((botId) =>
      readBotChatTreeParts(runtimeBotChatTreeHost(runtime), { botId })
    )
    treePartsByRuntime.set(runtime, treeParts)
  }
  return {
    ...runtimeBotChatTreeHost(runtime),
    treeParts,
    contentMatches: (bot, query) => indexedChatMatches(runtime, bot, query)
  }
}
