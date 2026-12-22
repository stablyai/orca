import { useMemo } from 'react'
import type { ConnectorAccessRequest } from '../../../src/shared/connector-bot-access-contract'
import {
  botItemActivityAt,
  isBotItemSnoozed,
  type BotItem
} from '../../../src/shared/bots/bot-items'
import type { ActivityBotRow } from '../activity/activity-entries'
import { isActivityItemCleared, useActivityItemClears } from '../activity/activity-item-clears'
import { useActivityBotItems } from '../activity/use-activity-bot-items'
import { rowNeedsYou, type AgentListRow } from '../agents/agent-list-rows'
import { itemQuestionLine } from '../bots/items/MobileBotItemRow'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { HomeBotRow } from './bots/home-bot-row-views'
import { feedAskLine } from './feed-ask-line'

/** One thing waiting on the owner, with the words that say what: never a bare count. */
export type FeedAsk =
  | { kind: 'agent'; key: string; at: number; row: AgentListRow; ask: string }
  | { kind: 'item'; key: string; at: number; bot: ActivityBotRow; item: BotItem; question: string }
  | {
      kind: 'access'
      key: string
      at: number
      bot: ActivityBotRow
      request: ConnectorAccessRequest
    }

/**
 * Everything waiting on you, newest first: chats stopped on a permission or a question, bot items that
 * need you, and people asking to use a bot. Home reads it once, so Feed, the Bots tab and its badge can
 * never disagree. `askingBotIds` are the bots with a row here: the strip marks exactly those.
 */
export function useFeedAsks(input: {
  agents: readonly AgentListRow[]
  bots: readonly HomeBotRow[]
  clients: readonly { hostId: string; client: RpcClient }[]
  active: boolean
  now: number
}): { asks: readonly FeedAsk[]; askingBotIds: ReadonlySet<string>; loading: boolean } {
  const t = useMobileTranslation()
  const { askingBots, itemsByBot, loading } = useActivityBotItems(
    input.bots,
    input.clients,
    input.active,
    null
  )
  const clears = useActivityItemClears()
  const { agents, now } = input
  const listed = useMemo(() => {
    const asks: FeedAsk[] = []
    for (const row of agents) {
      if (rowNeedsYou(row)) {
        const ask = feedAskLine(row.entry.agent, t)
        asks.push({ kind: 'agent', key: row.key, at: row.timeAt, row, ask })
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
    const askingBotIds = new Set(
      asks.flatMap((ask) =>
        ask.kind === 'agent' ? (ask.row.entry.bot ? [ask.row.entry.bot.id] : []) : [ask.bot.bot.id]
      )
    )
    return { asks, askingBotIds }
  }, [agents, askingBots, itemsByBot, clears, now, t])
  return { ...listed, loading }
}
