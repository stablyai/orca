import { useCallback } from 'react'
import type { DashboardBucket } from '../../../../../shared/agent-status/presentation/dashboard-snapshot'
import { useAgentPresentation } from '../../sidebar/workspace-card/activity/useWorktreeAgentRows'

export type AgentBucketCounts = Readonly<Record<DashboardBucket, number>>

export function useAgentBucketCounts(
  showChildAgents: boolean,
  showIdle: boolean
): AgentBucketCounts {
  return useAgentPresentation(
    'dashboard-counts',
    useCallback(
      (projection) => projection.dashboardCounts(showChildAgents, showIdle),
      [showChildAgents, showIdle]
    )
  )
}
