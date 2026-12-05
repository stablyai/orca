import type { TaskRow } from '../orchestration-records'
import type { OrchestrationDb } from '../orchestration-db'
import { transitionLifecycleWithDb } from '../lifecycle-transition'
import { taskNotFoundError } from '../../coordinator/dispatch/task-dispatch-refusal'

/** A Task its paired coordinator reopened gets a new attempt here once its latest attempt settled. */
export function reopenSettledAdoptedTask(
  db: OrchestrationDb,
  task: TaskRow,
  runId: string | undefined
): void {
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
  if (settled && task.status !== 'ready' && task.status !== 'pending') {
    transitionLifecycleWithDb(db.db, {
      entity: 'task',
      id: task.id,
      from: task.status,
      to: 'ready'
    })
  }
}
