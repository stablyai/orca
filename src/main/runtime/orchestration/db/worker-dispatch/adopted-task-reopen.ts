import type { TaskRow } from '../orchestration-records'
import type { OrchestrationDb } from '../orchestration-db'
import { taskNotFoundError } from '../../coordinator/dispatch/task-dispatch-refusal'

/** A Task its paired coordinator reopened gets a new attempt once its latest attempt settled. */
export function adoptedTaskNeedsReopen(
  db: OrchestrationDb,
  task: TaskRow,
  runId: string | undefined
): boolean {
  if (task.run_id !== runId) {
    throw taskNotFoundError(`Task ${task.id} was not found in Run ${runId ?? ''}.`, {
      taskId: task.id
    })
  }
  const latest = db.getDispatchContext(task.id)
  const worker = latest ? db.getWorkerDispatch(latest.id) : undefined
  const settled = worker
    ? ['succeeded', 'failed', 'stopped', 'abandoned'].includes(worker.state)
    : !latest || ['completed', 'failed', 'circuit_broken'].includes(latest.status)
  // A pending Task still waits on its dependencies; the ordinary promotion readies it.
  return settled && task.status !== 'ready' && task.status !== 'pending'
}
