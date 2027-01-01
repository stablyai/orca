import type { OrchestrationAgentView } from '../agent-view'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import {
  sliceAtCodeUnitLimit,
  sliceAtGraphemeCodeUnitLimit
} from '#shared/text/surrogate-safe-text-slice'

// The task row echoes the caller's spec back; the id, status, and optional passive note are what it acts on.
export const TASK_RECEIPT_VIEW: OrchestrationAgentView<
  RpcResultByMethod['orchestration.taskUpdate'],
  {
    taskId: string
    status: string
    dispatchId?: string
    note?: string
    updatedAt?: string
  }
> = {
  fields: (value) => ({
    taskId: value.task.id,
    status: value.task.status,
    ...(value.dispatchId ? { dispatchId: value.dispatchId } : {}),
    ...(value.progressNote !== undefined ? { note: value.progressNote } : {}),
    ...(value.progressUpdatedAt ? { updatedAt: value.progressUpdatedAt } : {})
  })
}

export const TASK_LIST_VIEW: OrchestrationAgentView<
  RpcResultByMethod['orchestration.taskList'],
  Record<string, unknown>
> = {
  // Specs and results are free text that grows with the Run; --full keeps them.
  fields: (r) => ({
    tasks: r.tasks.map((task) => ({
      id: task.id,
      status: task.status,
      title: task.display_name ?? task.task_title ?? sliceAtGraphemeCodeUnitLimit(task.spec, 60),
      deps: task.deps && task.deps !== '[]' ? task.deps : undefined,
      parentId: task.parent_id ?? undefined,
      dispatchId: task.dispatch_id ?? undefined,
      assignee: task.assignee_handle ?? undefined,
      lastAttempt: task.failed_attempt_status,
      lastFailure:
        task.last_failure == null ? undefined : sliceAtCodeUnitLimit(task.last_failure, 200)
    })),
    runId: r.runId,
    legacyReadOnly: r.legacyReadOnly || undefined
  })
}
