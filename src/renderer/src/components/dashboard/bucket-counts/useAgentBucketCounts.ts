import { useMemo } from 'react'
import type { DashboardBucket } from '#shared/agent-status/presentation/dashboard-snapshot'
import { useLiveDashboardSnapshot } from '../snapshot/useLiveDashboardSnapshot'
export type AgentBucketCounts = Readonly<Record<DashboardBucket | 'unknown', number>>
export function useAgentBucketCounts(): AgentBucketCounts {
  const { cards } = useLiveDashboardSnapshot(false)
  return useMemo(() => {
    const counts = { working: 0, attention: 0, done: 0, idle: 0, unknown: 0 }
    for (const card of cards) {
      counts[card.dispatchOnly ? 'unknown' : card.bucket]++
    }
    return counts
  }, [cards])
}
