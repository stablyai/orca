import { useMemo } from 'react'
import { useBots, useBotsEnabled } from '@/lib/bot-catalog'
import {
  useAppStoreFieldsWhen,
  useAppStoreKey,
  useAppStoreKeyWhen
} from '@/store/use-app-store-keys'
import {
  EMPTY_COUNTS,
  type DashboardCounts
} from '@/store/slices/agent-status/projection/agent-status-projection-types'
import { dashboardBotKey } from '../snapshot/dashboard-snapshot-bot'
import { useDashboardBotLineage } from '../snapshot/dashboard-bot-lineage'
import { createDashboardBotCountsReader, dashboardBotCountFields } from './dashboard-bot-counts'

export function useAgentBucketCounts(): DashboardCounts {
  const hidden = useAppStoreKey(
    'settings',
    (settings) => settings?.experimentalAgentDashboardHiddenBotKeys
  )
  const bots = useBots(useBotsEnabled() && Boolean(hidden?.length))
  const hiddenBots = useMemo(
    () => bots.filter((bot) => hidden?.includes(dashboardBotKey(bot))),
    [bots, hidden]
  )
  const lineage = useDashboardBotLineage(bots, hiddenBots)
  const read = useMemo(() => lineage && createDashboardBotCountsReader(lineage), [lineage])
  const filtered = useAppStoreFieldsWhen(
    Boolean(read),
    dashboardBotCountFields,
    (state) => read?.(state),
    undefined
  )
  const unfiltered = useAppStoreKeyWhen(
    !read,
    'agentStatusByPaneKey',
    (status) => status.projection.dashboardCounts(),
    EMPTY_COUNTS
  )
  return filtered ?? unfiltered
}
