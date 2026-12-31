import { useMemo } from 'react'
import type { AgentListRow } from '../agents/agent-list-rows'
import type { HomeBotRow } from '../home/bots/home-bot-row-views'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import {
  activityAgentMatchesFilters,
  activityBotMatchesFilters,
  activitySelectedBotIdentities,
  type ActivityBotRow
} from './activity-entries'
import { useActivityBotCount } from './use-activity-bot-items'

const EMPTY_BOT_FILTER: readonly string[] = []

/** Activity tab's pending badge, in the same host and bot scope as its list. */
export function useActivityNeedsYou(input: {
  agents: readonly AgentListRow[]
  botRows: readonly HomeBotRow[]
  clients: readonly { hostId: string; client: RpcClient }[]
  subscribed: boolean
  now: number
  filters?: { hostFilter: string | null; botFilter: readonly string[] }
}): number {
  const hostFilter = input.filters?.hostFilter ?? null
  const botFilter = input.filters?.botFilter ?? EMPTY_BOT_FILTER
  const activityBotRows = useMemo(
    () => input.botRows.filter((row): row is ActivityBotRow => row.kind === 'bot'),
    [input.botRows]
  )
  const selectedBotIdentities = useMemo(
    () => activitySelectedBotIdentities(activityBotRows, botFilter),
    [activityBotRows, botFilter]
  )
  const scopedAgents = useMemo(
    () =>
      input.agents.filter((row) =>
        activityAgentMatchesFilters(row, hostFilter, selectedBotIdentities)
      ),
    [input.agents, hostFilter, selectedBotIdentities]
  )
  const scopedBotRows = useMemo(
    () =>
      input.botRows.filter(
        (row): row is ActivityBotRow =>
          row.kind === 'bot' && activityBotMatchesFilters(row, hostFilter, botFilter)
      ),
    [input.botRows, hostFilter, botFilter]
  )
  const botCount = useActivityBotCount(scopedBotRows, input.clients, input.subscribed, input.now)
  return scopedAgents.length + botCount
}
