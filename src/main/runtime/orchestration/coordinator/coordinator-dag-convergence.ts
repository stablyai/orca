import type { OrchestrationDb } from '../db/orchestration-db'
import { totalTaskCount } from '../db/tasks/task-status-queries'

export type DagConvergence = 'empty' | 'all-done' | 'active'

export function evaluateDagConvergence(
  db: OrchestrationDb,
  onLog: (msg: string) => void
): DagConvergence {
  const counts = db.tasks.countTasksByStatus()
  if (totalTaskCount(counts) === 0) {
    return 'empty'
  }

  const active = counts.ready + counts.dispatched + counts.pending
  if (active === 0 && counts.blocked === 0) {
    return 'all-done'
  }

  // With no active task, blocked dependencies can never be satisfied.
  if (active === 0 && counts.blocked > 0) {
    onLog(
      `Stuck: ${counts.blocked} tasks blocked with no active tasks. Resolve decision gates to continue.`
    )
  }

  return 'active'
}
