import { indexHomeBots } from './bots/home-bot-route'
import type { HomeComputerEntry } from './bots/home-computer-record'
import { useMemo } from 'react'
import type { ConnectorAccessRequest } from '../../../src/shared/connector-bot-access-contract'
import {
  botItemActivityAt,
  isBotItemSnoozed,
  type BotItem
} from '../../../src/shared/bots/items/bot-items'
import type { ActivityBotRow } from '../activity/activity-entries'
import {
  botsWithClears,
  isActivityItemCleared,
  useActivityItemClears
} from '../activity/activity-item-clears'
import { useActivityBotItems } from '../activity/use-activity-bot-items'
import { rowNeedsYou, type AgentListRow } from '../agents/agent-list-rows'
import { itemQuestionLine } from '../bots/items/MobileBotItemRow'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { HomeBotRow } from './bots/home-bot-row-views'
import { feedAskLine } from './feed-ask-line'

/** One thing waiting on the owner, with the words that say what: never a bare count. */
export type FeedAsk =
  | { kind: 'agent'; key: string; at: number; row: AgentListRow; bot?: ActivityBotRow; ask: string }
  | { kind: 'item'; key: string; at: number; bot: ActivityBotRow; item: BotItem; question: string }
  | {
      kind: 'access'
      key: string
      at: number
      bot: ActivityBotRow
      request: ConnectorAccessRequest
    }

// Enough for the badges beside other tabs; Activity and the Bots tab read the rest.
export const FEED_ASKS_SHOWN = 3
const EMPTY_UNFETCHED_ITEMS: ReadonlyMap<string, number> = new Map()

/**
 * Everything waiting on you, newest first: chats stopped on a permission or a question, bot items that
 * need you, and people asking to use a bot. Uncleared bot item-list reads are capped to
 * `FEED_ASKS_SHOWN`; passing `maxItemBots: null` reads every waiting bot (used while the Bots tab is active).
 */
export function useFeedAsks(input: {
  agents: readonly AgentListRow[]
  bots: readonly HomeBotRow[]
  routes?: readonly HomeComputerEntry[]
  clients: readonly { hostId: string; client: RpcClient }[]
  active: boolean
  now: number
  /** Cap on uncleared bot item-list reads (`null` reads every waiting bot; defaults to `FEED_ASKS_SHOWN`). */
  maxItemBots?: number | null
}): {
  asks: readonly FeedAsk[]
  botForAgent: ReturnType<typeof indexHomeBots>
  askingBotIds: ReadonlySet<string>
  unfetchedAsks: number
  unfetchedBots: number
  unfetchedItemsByBot: ReadonlyMap<string, number>
  loading: boolean
} {
  const t = useMobileTranslation()
  const clears = useActivityItemClears()
  const alwaysRead = useMemo(() => botsWithClears(clears), [clears])
  const maxItemBots = input.maxItemBots === undefined ? FEED_ASKS_SHOWN : input.maxItemBots
  const itemsOptions = useMemo(
    () => (maxItemBots === null ? undefined : { maxItemBots, alwaysRead }),
    [maxItemBots, alwaysRead]
  )
  const { askingBots, itemsByBot, loading } = useActivityBotItems(
    input.bots,
    input.clients,
    input.active,
    null,
    itemsOptions
  )
  const { agents, now, bots, routes } = input
  const botForAgent = useMemo(() => indexHomeBots(bots, routes), [bots, routes])
  const listed = useMemo(() => {
    const asks: FeedAsk[] = []
    for (const row of agents) {
      if (rowNeedsYou(row)) {
        const ask = feedAskLine(row.entry.agent, t)
        asks.push({ kind: 'agent', key: row.key, at: row.timeAt, row, bot: botForAgent(row), ask })
      }
    }
    for (const bot of askingBots) {
      for (const item of itemsByBot.get(bot.key) ?? []) {
        // An item set to Needs you without a question still waits; its title says what on.
        const question = itemQuestionLine(item, t) || item.title
        if (!isBotItemSnoozed(item, now) && !isActivityItemCleared(clears, bot, item)) {
          const key = `${bot.key}\nitem:${item.uid}`
          asks.push({ kind: 'item', key, at: botItemActivityAt(item, now), bot, item, question })
        }
      }
      for (const request of bot.accessRequests ?? []) {
        if (request.expiresAt > now) {
          const key = `${bot.key}\naccess:${request.requestId}`
          asks.push({ kind: 'access', key, at: request.createdAt, bot, request })
        }
      }
    }
    asks.sort((a, b) => b.at - a.at || (a.key < b.key ? -1 : 1))
    const askingBotIds = new Set(asks.flatMap(({ bot }) => (bot ? [bot.key] : [])))
    let unfetchedAsks = 0
    let unfetchedBots = 0
    let unfetchedItemsByBot: Map<string, number> | null = null
    for (const bot of askingBots) {
      const count = bot.itemsNeedingYou ?? 0
      // Any bot whose items have not landed yet (past cap, loading, failed, or idle) keeps its count
      // and orange ring, without badge or face flicker.
      if (count > 0 && itemsByBot.get(bot.key) === undefined) {
        unfetchedAsks += count
        unfetchedItemsByBot ??= new Map()
        unfetchedItemsByBot.set(bot.key, count)
        if (!askingBotIds.has(bot.key)) {
          unfetchedBots += 1
        }
        askingBotIds.add(bot.key)
      }
    }
    return {
      asks,
      askingBotIds,
      unfetchedAsks,
      unfetchedBots,
      unfetchedItemsByBot: unfetchedItemsByBot ?? EMPTY_UNFETCHED_ITEMS
    }
  }, [agents, askingBots, itemsByBot, clears, now, t, botForAgent])
  return { ...listed, loading, botForAgent }
}
