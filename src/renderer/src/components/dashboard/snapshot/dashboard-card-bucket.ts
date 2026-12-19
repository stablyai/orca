import type {
  DashboardBucket,
  DashboardCardBaseDisplayState
} from '../../../../../shared/agent-status/presentation/dashboard-snapshot'

export function dashboardBucketForDotState(state: DashboardCardBaseDisplayState): DashboardBucket {
  switch (state) {
    case 'working':
    case 'monitoring':
      return 'working'
    case 'idle':
      return 'idle'
    // Acknowledged completions already fold to idle. An unread Stop may contain a plain-text question.
    case 'done':
    case 'blocked':
    case 'waiting':
      return 'attention'
  }
}
