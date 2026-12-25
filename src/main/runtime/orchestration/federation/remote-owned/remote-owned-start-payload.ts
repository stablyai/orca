import type { z } from 'zod'
import type { WorkerStartParams } from '../../../../../shared/rpc-contract/orchestration/orchestration-worker-start-params'
import type { TaskRow } from '../../db/orchestration-records'

type StartParams = z.infer<typeof WorkerStartParams>

export function remoteStartTaskCreation(
  params: StartParams,
  exists: boolean,
  deps: string[] | undefined,
  coordinator: { terminalHandle?: string | null; paneKey?: string | null } | null | undefined,
  generation: number
) {
  return exists
    ? undefined
    : {
        spec: params.spec!,
        taskTitle: params.taskTitle,
        displayName: params.taskDisplayName,
        deps,
        parentId: params.parent,
        createdByTerminalHandle: coordinator?.terminalHandle ?? undefined,
        createdByPaneKey: coordinator?.paneKey ?? undefined,
        createdByRunGeneration: generation
      }
}

export function remoteOwnedStartPayload<T extends object>(
  options: T,
  retryOf: string | undefined,
  task: Pick<TaskRow, 'id' | 'spec' | 'task_title' | 'display_name'>,
  retriedHere: boolean
) {
  return {
    ...options,
    ...(retryOf && !retriedHere
      ? { retryOf, task: task.id }
      : {
          spec: task.spec,
          ...(task.task_title ? { taskTitle: task.task_title } : {}),
          ...(task.display_name ? { taskDisplayName: task.display_name } : {})
        }),
    adoptTaskId: task.id
  }
}
