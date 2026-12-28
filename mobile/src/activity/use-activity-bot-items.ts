import {
  useQueries,
  useQueryClient,
  type QueryClient,
  type QueryObserverResult
} from '@tanstack/react-query'
import { useCallback, useEffect, useMemo } from 'react'
import { isBotItemSnoozed, type BotItem } from '../../../src/shared/bots/items/bot-items'
import type { HomeBotRow } from '../home/bots/home-bot-rows'
import { homeBotsQuery } from '../home/bots/home-bots-query'
import { hostObserverOptions } from '../query/host-query'
import type { HostQueryKey } from '../query/host-query-key'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { activityBotItemsQuery, type ActivityBotItemsInput } from './activity-bot-items-query'
import {
  botsWithClears,
  isActivityItemCleared,
  useActivityItemClears
} from './activity-item-clears'
import { activityAskingBots, type ActivityBotRow } from './activity-entries'

const itemsTarget = (bot: ActivityBotRow) => ({ exec: bot.executionHost })
const itemsInput = (bot: ActivityBotRow): ActivityBotItemsInput => ({
  botId: bot.bot.id,
  count: bot.itemsNeedingYou ?? 0
})
const combineItems = (results: QueryObserverResult<readonly BotItem[]>[]) => ({
  data: results.map((result) => result.data),
  pending: results.some((result) => result.isPending),
  // Disconnected hosts never read, and retries after a failed read keep showing the fallback count.
  loading: results.some(
    (result) => result.isPending && result.fetchStatus !== 'idle' && result.errorUpdateCount === 0
  ),
  failed: results.some((result) => result.isError)
})

function pruneObsoleteBotItemQueries(
  queryClient: QueryClient,
  botRows: readonly HomeBotRow[],
  hostFilter: string | null
): void {
  const liveCounts = new Map<string, number>()
  for (const row of botRows) {
    if (row.kind === 'bot' && !row.offline) {
      liveCounts.set(
        `${row.pairedHostId}\n${row.executionHost}\n${row.bot.id}`,
        row.itemsNeedingYou ?? 0
      )
    }
  }
  if (liveCounts.size === 0) {
    return
  }
  queryClient.removeQueries({
    queryKey: hostFilter === null ? ['orca'] : ['orca', hostFilter],
    type: 'inactive',
    predicate: ({ queryKey }) => {
      if (queryKey[2] !== activityBotItemsQuery.family) {
        return false
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: activity.botItems queries are built by hostQueryKey with ActivityBotItemsInput.
      const [, hostId, , target, input] = queryKey as HostQueryKey
      const botId = typeof input.botId === 'string' ? input.botId : null
      const count = typeof input.count === 'number' ? input.count : null
      if (botId === null || count === null) {
        return false
      }
      const currentCount = liveCounts.get(`${hostId}\n${target.exec}\n${botId}`)
      return currentCount !== undefined && currentCount !== count
    }
  })
}

export type ActivityBotItemsOptions = {
  /** Cap on uncleared bots whose item lists are read; bots matching `alwaysRead` still read too. */
  maxItemBots?: number
  alwaysRead?: (bot: ActivityBotRow) => boolean
  /** Observer-level `staleTime` override; Activity passes `0` to revalidate same-count replacements on open. */
  staleTime?: number
}

/** The asking bots and each one's Needs you items. Only a bot whose computer counts an item is read,
 *  and only while `subscribed`; a moved count re-reads. */
export function useActivityBotItems(
  botRows: readonly HomeBotRow[],
  clients: readonly { hostId: string; client: RpcClient }[],
  subscribed: boolean,
  hostFilter: string | null,
  options?: ActivityBotItemsOptions
) {
  const queryClient = useQueryClient()
  const askingBots = useMemo(
    () =>
      activityAskingBots(botRows).filter(
        (bot) => hostFilter === null || bot.pairedHostId === hostFilter
      ),
    [botRows, hostFilter]
  )
  const maxItemBots = options?.maxItemBots
  const alwaysRead = options?.alwaysRead
  const staleTime = options?.staleTime
  const itemBots = useMemo(() => {
    const withItems = askingBots.filter((bot) => (bot.itemsNeedingYou ?? 0) > 0)
    if (maxItemBots === undefined) {
      return withItems
    }
    const picked: ActivityBotRow[] = []
    let capped = 0
    for (const bot of withItems) {
      if (alwaysRead?.(bot)) {
        picked.push(bot)
      } else if (capped < maxItemBots) {
        picked.push(bot)
        capped += 1
      }
    }
    return picked
  }, [askingBots, maxItemBots, alwaysRead])
  const queries = useMemo(() => {
    const byHost = new Map(clients.map((entry) => [entry.hostId, entry.client]))
    return itemBots.map((bot) => {
      const observer = hostObserverOptions(
        activityBotItemsQuery,
        byHost.get(bot.pairedHostId) ?? null,
        bot.pairedHostId,
        itemsTarget(bot),
        itemsInput(bot)
      )
      return staleTime === undefined ? observer : { ...observer, staleTime }
    })
  }, [itemBots, clients, staleTime])
  const {
    data: results,
    pending,
    loading,
    failed
  } = useQueries({ queries, combine: combineItems, subscribed })
  // Drop cached lists for past counts so a recurring count (2 -> 3 -> 2) cannot serve stale items.
  useEffect(() => {
    if (subscribed) {
      pruneObsoleteBotItemQueries(queryClient, botRows, hostFilter)
    }
  }, [subscribed, queryClient, botRows, hostFilter])
  const itemsByBot = useMemo(
    () => new Map(itemBots.map((bot, at) => [bot.key, results[at]])),
    [itemBots, results]
  )
  const refetch = useCallback(
    () =>
      queryClient.refetchQueries(
        {
          queryKey: hostFilter === null ? ['orca'] : ['orca', hostFilter],
          predicate: ({ queryKey }) =>
            queryKey[2] === homeBotsQuery.family || queryKey[2] === activityBotItemsQuery.family,
          type: 'active'
        },
        { cancelRefetch: false }
      ),
    [queryClient, hostFilter]
  )
  return { askingBots, itemsByBot, refetch, pending, loading, failed }
}

// Counts alone cannot tell whether a cleared question moved. Share the tab's reads for just those bots.
export function useActivityBotCount(
  rows: readonly HomeBotRow[],
  clients: readonly { hostId: string; client: RpcClient }[],
  subscribed: boolean,
  now: number
): number {
  const clears = useActivityItemClears()
  const asking = useMemo(() => activityAskingBots(rows), [rows])
  const marked = useMemo(() => asking.filter(botsWithClears(clears)), [asking, clears])
  const { itemsByBot } = useActivityBotItems(marked, clients, subscribed, null)
  return asking.reduce((sum, bot) => {
    const count = itemsByBot
      .get(bot.key)
      ?.filter(
        (item) => !isBotItemSnoozed(item, now) && !isActivityItemCleared(clears, bot, item)
      ).length
    const access = bot.accessRequests?.filter((request) => request.expiresAt > now).length
    return sum + (count ?? bot.itemsNeedingYou ?? 0) + (access ?? 0)
  }, 0)
}
