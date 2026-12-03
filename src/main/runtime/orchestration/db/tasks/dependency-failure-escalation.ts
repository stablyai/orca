import { buildOrchestrationTaskDisplayMetadata } from '../../../../../shared/orchestration/orchestration-task-display'
import { DEPENDENCY_FAILURE_SENDER } from '../../../../../shared/orchestration/mailbox/dependency-failure-sender'
import type { OrchestrationDb } from '../orchestration-db'

function describeTask(db: OrchestrationDb, taskId: string): string {
  const task = db.getTask(taskId)
  if (typeof task?.spec !== 'string') {
    return taskId
  }
  const { taskTitle } = buildOrchestrationTaskDisplayMetadata({
    spec: task.spec,
    taskTitle: task.task_title,
    displayName: task.display_name
  })
  return taskTitle ? `"${taskTitle}" (${taskId})` : taskId
}

/**
 * Tells the Run's coordinator, once per failure, which Tasks the failure just blocked. It joins the
 * failure's own mail in the Run mailbox, so the wake that mail brings delivers both. Mail failure
 * must never undo the Task failure that caused it.
 */
export function escalateDependencyFailure(
  db: OrchestrationDb,
  failedTaskId: string,
  blockedTaskIds: readonly string[]
): void {
  try {
    const failed = db.getTask(failedTaskId)
    const run = failed ? db.getRun?.(failed.run_id) : undefined
    if (!failed || !run) {
      return
    }
    const to =
      run.legacy !== 1
        ? `run:${run.id}`
        : (db.getActiveCoordinatorRun?.()?.coordinator_handle ?? null)
    if (!to) {
      console.warn('[orchestration] no coordinator to tell about Tasks blocked by a failure', {
        taskId: failedTaskId,
        blockedTaskIds
      })
      return
    }
    const blocked = blockedTaskIds.map((id) => `- ${describeTask(db, id)}`).join('\n')
    const count = blockedTaskIds.length
    db.insertMessage({
      from: DEPENDENCY_FAILURE_SENDER,
      to,
      subject: `${count} Task${count === 1 ? '' : 's'} blocked behind failed ${failedTaskId}`,
      body:
        `Task ${describeTask(db, failedTaskId)} failed, so these Tasks can no longer become ready ` +
        `and are now blocked:\n${blocked}\n\n` +
        'Retry or correct the failed Task to release them, or update the blocked Tasks yourself.',
      type: 'escalation',
      priority: 'high',
      payload: JSON.stringify({
        reason: 'dependency_failed',
        taskId: failedTaskId,
        blockedTaskIds
      }),
      runId: run.id
    })
  } catch (error) {
    console.warn('[orchestration] failed to report Tasks blocked by a failed dependency', {
      taskId: failedTaskId,
      error
    })
  }
}
