import { useMemo } from 'react'
import { useBots, useBotsEnabled } from '@/lib/bot-catalog'
import { useAppStateValue } from '@/store/retained-views/app-state-view'
import type { DashboardCounts } from '@/store/slices/agent-status/projection/agent-status-projection-types'
import { dashboardBotKey } from '../snapshot/dashboard-snapshot-bot'
import { useDashboardBotLineage } from '../snapshot/dashboard-bot-lineage'
import { createDashboardBotCountsReader } from './dashboard-bot-counts'

export function useAgentBucketCounts(): DashboardCounts {
  const hidden = useAppStateValue((s) => s.settings?.experimentalAgentDashboardHiddenBotKeys)
  const bots = useBots(useBotsEnabled() && Boolean(hidden?.length))
  const hiddenBots = useMemo(
    () => bots.filter((bot) => hidden?.includes(dashboardBotKey(bot))),
    [bots, hidden]
  )
  const lineage = useDashboardBotLineage(bots, hiddenBots)
  const read = useMemo(() => lineage && createDashboardBotCountsReader(lineage), [lineage])
  return useAppStateValue((state) =>
    read ? read(state) : state.agentStatusByPaneKey.projection.dashboardCounts()
  )
}
