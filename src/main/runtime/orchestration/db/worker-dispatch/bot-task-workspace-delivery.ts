import { z } from 'zod'
import {
  TaskWorkspacePlacementSchema,
  type TaskWorkspacePlacement
} from '../../../../../shared/rpc-contract/orchestration/task-workspace-routing-params'
import { lazyZodSchema } from '../../../../../shared/schema/lazy-zod-schema'
import type { OrchestrationDb } from '../orchestration-db'

export type BotTaskWorkspaceDelivery = {
  key: string
  placement: TaskWorkspacePlacement
}

const taskWorkspaceDeliveryKeySql = `CASE WHEN json_valid(start_options)
  THEN json_extract(start_options, '$.taskWorkspaceDelivery.key') END`

export const BOT_TASK_WORKSPACE_DELIVERY_INDEX_SQL = `
CREATE UNIQUE INDEX IF NOT EXISTS idx_worker_task_workspace_delivery
  ON worker_dispatches (${taskWorkspaceDeliveryKeySql})
  WHERE ${taskWorkspaceDeliveryKeySql} IS NOT NULL;
`

const StartOptions = lazyZodSchema(() =>
  z.object({
    taskWorkspaceDelivery: z.object({ placement: TaskWorkspacePlacementSchema })
  })
)

export function findBotTaskWorkspaceDelivery(db: OrchestrationDb, key: string) {
  const id = db.db
    .prepare(`SELECT dispatch_id FROM worker_dispatches WHERE ${taskWorkspaceDeliveryKeySql} = ?`)
    .get(key)?.dispatch_id
  const row = typeof id === 'string' ? db.getWorkerDispatch(id) : undefined
  if (!row) {
    return undefined
  }
  const options: unknown = JSON.parse(row.start_options)
  const parsed = StartOptions.parse(options)
  return { row, placement: parsed.taskWorkspaceDelivery.placement }
}
