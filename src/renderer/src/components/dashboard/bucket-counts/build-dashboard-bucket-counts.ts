import type { DashboardSnapshotState } from '../snapshot/build-dashboard-snapshot'

/** The accepted projection adjusts four totals from changed rows and workspace membership. */
export function buildDashboardBucketCounts(
  state: Pick<DashboardSnapshotState, 'agentStatusByPaneKey'> &
    Partial<Pick<DashboardSnapshotState, 'settings'>>,
  _now: number
) {
  return state.agentStatusByPaneKey.projection.dashboardCounts({
    includeSleeping: state.settings?.experimentalAgentDashboardShowSleeping === true
  })
}
