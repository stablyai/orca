import { useMemo } from 'react'
import { useActivityNeedsYou } from '../activity/use-activity-needs-you'
import type { AgentListRow } from '../agents/agent-list-rows'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { HomeBots } from './bots/home-bot-rows'
import type { HomeBotRow } from './bots/home-bot-row-views'
import { useSettledBotsList } from './bots/use-settled-bots-list'
import { useAppInForeground } from './use-app-in-foreground'
import { botAskCount, feedAskRows } from './feed-ask-rows'
import type { useFeedAsks } from './use-feed-asks'

function activityFilterScopeKey(hostFilter: string | null, botFilter: readonly string[]): string {
  return JSON.stringify([hostFilter, [...botFilter].sort()])
}

export function useHomeActivityBots(input: {
  agents: readonly AgentListRow[]
  botRows: readonly HomeBotRow[]
  clients: readonly { hostId: string; client: RpcClient }[]
  homeFocused: boolean
  now: number
  hostFilter: string | null
  botFilter: readonly string[]
  hostCatalogLoaded: boolean
  bots: HomeBots & { settled: boolean; scope: string }
  needsYou: ReturnType<typeof useFeedAsks>
}) {
  const {
    agents,
    botRows,
    clients,
    homeFocused,
    now,
    hostFilter,
    botFilter,
    hostCatalogLoaded,
    bots,
    needsYou
  } = input
  const activityFilterScope = activityFilterScopeKey(hostFilter, botFilter)
  const liveActivityNeedsYou = useActivityNeedsYou({
    agents,
    botRows,
    clients,
    subscribed: homeFocused,
    now,
    filters: { hostFilter, botFilter }
  })
  const watching = useAppInForeground(homeFocused)
  const { asks, askingBotIds, unfetchedItemsByBot } = needsYou
  const botAsks = useMemo(
    () => botAskCount(feedAskRows(needsYou.asks, bots.rows)) + needsYou.unfetchedAsks,
    [needsYou.asks, needsYou.unfetchedAsks, bots.rows]
  )
  const liveList = useMemo(
    () => ({
      bots,
      asks,
      askingBotIds,
      unfetchedItemsByBot,
      now,
      botAsks,
      activityNeedsYou: liveActivityNeedsYou,
      activityFilterScope
    }),
    [
      bots,
      asks,
      askingBotIds,
      unfetchedItemsByBot,
      now,
      botAsks,
      liveActivityNeedsYou,
      activityFilterScope
    ]
  )
  const settledList = useSettledBotsList({
    current: liveList,
    scope: bots.scope,
    settled: hostCatalogLoaded && bots.settled,
    loading: needsYou.loading,
    watching
  })
  return {
    activityNeedsYou:
      settledList === null
        ? 0
        : settledList.activityFilterScope === activityFilterScope
          ? settledList.activityNeedsYou
          : liveActivityNeedsYou,
    botAsks: settledList?.botAsks ?? 0,
    botsList: settledList ?? liveList,
    botsListReady: settledList !== null
  }
}
