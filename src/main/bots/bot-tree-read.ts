// `bots.tree`: what `orca bot tree` prints, joined on this host from orchestration, chat, workspace
// and item records by id only.
import { hostname } from 'node:os'
import type { Bot } from '../../shared/bot-types'
import { NO_HOME_CHAT_ID } from '../../shared/bots/bot-chat-tree-model'
import type { BotItem } from '../../shared/bots/bot-items'
import {
  BOT_TREE_FINISHED_SHOWN,
  filterBotTree,
  groupBotTreeWorkers,
  type BotTreeBot,
  type BotTreeResult,
  type BotTreeWorkerGroup
} from '../../shared/bots/bot-tree'
import type { BotTreeReadParams } from '../../shared/rpc-contract/bots-tree-params'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { BotItemListQuery } from './bot-items-reads'
import {
  choice,
  readBotFacts,
  unlistedChat,
  type BotFacts,
  type BotTreeDispatch
} from './bot-tree-facts'
import { botTreeItems, itemOnlyDispatches, readBotTreeItems, uniquePrs } from './bot-tree-items'
import { readBotTreeWorkers } from './bot-tree-workers'

export type BotTreeReadOptions = BotTreeReadParams & {
  bots: readonly Bot[]
  currentBotId: string | null
  /** Which items the caller may read. */
  itemScope: Pick<BotItemListQuery, 'actsForAccounts'>
}

export async function readBotTree(
  runtime: OrcaRuntimeService,
  options: BotTreeReadOptions
): Promise<BotTreeResult> {
  const everything = options.full === true || options.orphans === true
  const db = runtime.getOrchestrationDb()
  const facts: BotFacts[] = []
  for (const bot of options.bots) {
    facts.push(await readBotFacts(runtime, bot))
  }
  const itemsByBot = new Map<string, BotItem[]>()
  const unreadableItems = new Set<string>()
  for (const entry of facts) {
    const items = await readBotTreeItems(
      runtime,
      entry.bot.id,
      entry.dispatches.map((dispatch) => dispatch.id),
      everything,
      options.itemScope
    ).catch((error: unknown) => {
      console.warn('[bots] failed to read items for the bot tree:', error)
      unreadableItems.add(entry.bot.id)
      return []
    })
    itemsByBot.set(entry.bot.id, items)
  }
  // After every bot's own, so a worker another listed bot placed stays with it.
  const recovered = facts.flatMap((entry) =>
    itemOnlyDispatches(db, entry, itemsByBot.get(entry.bot.id) ?? [])
  )
  // An item can reach a worker another bot's chat started; that chat is not missing.
  for (const { botId, chatId } of recovered) {
    const chats = facts.find((entry) => entry.bot.id === botId)!.chats
    const chat = chatId && !chats.has(chatId) ? unlistedChat(chatId) : null
    if (chat) {
      chats.set(chat.chatId, chat)
    }
  }
  // Across bots too: a worker followed up from another bot's chat lists once, where it started.
  const seen = new Set<string>()
  const groups = groupBotTreeWorkers(
    [...facts.flatMap((entry) => entry.dispatches), ...recovered].filter(
      (dispatch) => !seen.has(dispatch.id) && seen.add(dispatch.id)
    )
  )

  const shownGroups: BotTreeWorkerGroup<BotTreeDispatch>[] = []
  const hiddenByChat = new Map<string, number>()
  const finishedByChat = new Map<string, number>()
  for (const group of groups.toSorted(
    (a, b) => b.dispatches.at(-1)!.createdAt - a.dispatches.at(-1)!.createdAt
  )) {
    const first = group.dispatches[0]!
    const key = `${first.botId}\0${first.chatId}`
    if (!everything && group.dispatches.at(-1)!.settled) {
      const finished = finishedByChat.get(key) ?? 0
      finishedByChat.set(key, finished + 1)
      if (options.active || finished >= BOT_TREE_FINISHED_SHOWN) {
        hiddenByChat.set(key, (hiddenByChat.get(key) ?? 0) + 1)
        continue
      }
    }
    shownGroups.push(group)
  }

  const workersByChat = await readBotTreeWorkers(
    runtime,
    facts,
    groups,
    shownGroups,
    options.active === true
  )

  const homes = new Map(
    runtime.listFolderWorkspaces().map((folder) => [folder.id, folder.folderPath])
  )
  const itemsOfBot = new Map(
    facts.map(({ bot, chats, rootOf }) => [
      bot.id,
      botTreeItems(db, itemsByBot.get(bot.id) ?? [], chats, rootOf)
    ])
  )
  // A bot can attach its worker to another bot's item, so a worker joins every item read here.
  const readItems = [...itemsOfBot.values()].flat()
  const bots: BotTreeBot[] = []
  for (const { bot, chats } of facts) {
    const prefix = `${bot.id}\0`
    for (const [key, workers] of workersByChat) {
      const chatId = key.slice(prefix.length)
      if (key.startsWith(prefix) && !chats.has(chatId)) {
        const unknown = chatId === 'unknown'
        chats.set(chatId, {
          chatId,
          title: unknown ? 'Unknown chat' : 'Missing chat',
          origin: 'unknown',
          state: 'missing',
          lastActiveAt: Math.max(...workers.map((worker) => worker.startedAt ?? 0)),
          ...choice(null, null, null),
          itemIds: [],
          workers: [],
          finishedHidden: 0,
          problems: [unknown ? 'origin-unknown' : 'origin-chat-missing']
        })
      }
    }
    const items = itemsOfBot.get(bot.id) ?? []

    const shownDispatchIds = shownGroups.flatMap((group) =>
      group.dispatches[0]!.botId === bot.id ? group.dispatches.map((dispatch) => dispatch.id) : []
    )
    // Closed items list only beside a shown worker, unless everything was asked for.
    const kept = items.filter(
      (entry) =>
        everything ||
        !['done', 'canceled'].includes(entry.item.status) ||
        entry.item.problems.length > 0 ||
        shownDispatchIds.some((id) => entry.linkedDispatchIds.has(id))
    )
    const listed = [...chats.values()].map((chat) => {
      const workers = (workersByChat.get(`${prefix}${chat.chatId}`) ?? []).map((worker) => {
        const linked = readItems.filter((entry) =>
          worker.dispatchIds.some((id) => entry.linkedDispatchIds.has(id))
        )
        return {
          ...worker,
          itemIds: linked.map((entry) => entry.item.id),
          prs: uniquePrs([...worker.prs, ...linked.flatMap((entry) => entry.item.prs)])
        }
      })
      return {
        ...chat,
        workers,
        itemIds: kept.flatMap((entry) =>
          entry.item.chatId === chat.chatId ? [entry.item.id] : []
        ),
        finishedHidden: hiddenByChat.get(`${prefix}${chat.chatId}`) ?? 0
      }
    })
    const openItem = (id: string) =>
      kept.some(
        (entry) => entry.item.id === id && !['done', 'canceled'].includes(entry.item.status)
      )
    bots.push({
      id: bot.id,
      name: bot.name,
      ...choice(bot.agent, bot.launch?.model, bot.launch?.options?.effort),
      paused: bot.paused,
      folderWorkspaceId: bot.folderWorkspaceId,
      homePath: homes.get(bot.folderWorkspaceId) ?? null,
      current: bot.id === options.currentBotId,
      chats: listed
        .filter((chat) => {
          if (chat.workers.length > 0 || chat.problems.length > 0) {
            return true
          }
          // Another bot's chat is here only for its workers.
          if (chat.state === 'not-listed') {
            return chat.finishedHidden > 0
          }
          if (chat.chatId === NO_HOME_CHAT_ID) {
            return false
          }
          return everything || chat.state !== 'closed' || chat.itemIds.some(openItem)
        })
        .toSorted(
          (a, b) =>
            Number(b.origin === 'home') - Number(a.origin === 'home') ||
            Number(a.state === 'closed') - Number(b.state === 'closed') ||
            b.lastActiveAt - a.lastActiveAt
        ),
      items: kept.map((entry) => entry.item),
      ...(unreadableItems.has(bot.id) ? { itemsUnavailable: true as const } : {})
    })
  }
  return filterBotTree(
    { hostName: hostname(), generatedAt: Date.now(), bots },
    { active: options.active, orphans: options.orphans }
  )
}
