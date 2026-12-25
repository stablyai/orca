import type { OrchestrationDb } from '../orchestration-db'
import type { TaskStatus } from '../orchestration-records'

export type TaskStatusCounts = Record<TaskStatus, number>

export function totalTaskCount(counts: TaskStatusCounts): number {
  return (
    counts.pending +
    counts.ready +
    counts.dispatched +
    counts.completed +
    counts.failed +
    counts.blocked
  )
}

function isTaskStatus(value: unknown): value is TaskStatus {
  return (
    value === 'pending' ||
    value === 'ready' ||
    value === 'dispatched' ||
    value === 'completed' ||
    value === 'failed' ||
    value === 'blocked'
  )
}

/** Counts tasks per status using covering index idx_tasks_status without loading spec blobs. */
export function countTasksByStatus(this: OrchestrationDb): TaskStatusCounts {
  const counts: TaskStatusCounts = {
    pending: 0,
    ready: 0,
    dispatched: 0,
    completed: 0,
    failed: 0,
    blocked: 0
  }
  const rows = this.db.prepare('SELECT status, COUNT(*) AS count FROM tasks GROUP BY status').all()
  for (const row of rows) {
    if (
      typeof row !== 'object' ||
      row === null ||
      !('status' in row) ||
      !('count' in row) ||
      !isTaskStatus(row.status) ||
      typeof row.count !== 'number'
    ) {
      throw new Error('Unexpected SQLite task status count row')
    }
    counts[row.status] = row.count
  }
  return counts
}

/** Counts tasks in one status via covering index range seek (O(matching) instead of scanning all tasks). */
export function countTasksWithStatus(this: OrchestrationDb, status: TaskStatus): number {
  const row = this.db.prepare('SELECT COUNT(*) AS count FROM tasks WHERE status = ?').get(status)
  if (
    typeof row !== 'object' ||
    row === null ||
    !('count' in row) ||
    typeof row.count !== 'number'
  ) {
    throw new Error('Unexpected SQLite task count row')
  }
  return row.count
}

/** Returns only task ids matching a status in insertion order without walking spec overflow pages. */
export function listTaskIdsByStatus(this: OrchestrationDb, status: TaskStatus): string[] {
  const rows = this.db.prepare('SELECT id FROM tasks WHERE status = ? ORDER BY rowid').all(status)
  return rows.flatMap((row) =>
    typeof row === 'object' && row !== null && 'id' in row && typeof row.id === 'string'
      ? [row.id]
      : []
  )
}
