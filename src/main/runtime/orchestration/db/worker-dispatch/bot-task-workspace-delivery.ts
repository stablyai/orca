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
  selectors?: { repo?: string; worktree?: string }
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
    taskWorkspaceDelivery: z.object({
      placement: TaskWorkspacePlacementSchema,
      selectors: z
        .object({ repo: z.string().optional(), worktree: z.string().optional() })
        .optional()
    })
  })
)

const WorktreeEffect = lazyZodSchema(() =>
  z.object({ kind: z.literal('worktree'), id: z.string(), name: z.string() })
)

function createdWorktreeName(effects: string, worktreeId: string): string | undefined {
  const rows: unknown = JSON.parse(effects)
  if (Array.isArray(rows)) {
    for (const effect of rows) {
      const parsed = WorktreeEffect.safeParse(effect)
      if (parsed.success && parsed.data.id === worktreeId) {
        return parsed.data.name
      }
    }
  }
  return undefined
}

export function findBotTaskWorkspaceDelivery(db: OrchestrationDb, key: string) {
  const id = db.db
    .prepare(`SELECT dispatch_id FROM worker_dispatches WHERE ${taskWorkspaceDeliveryKeySql} = ?`)
    .get(key)?.dispatch_id
  const row = typeof id === 'string' ? db.getWorkerDispatch(id) : undefined
  if (!row) {
    return undefined
  }
  const options: unknown = JSON.parse(row.start_options)
  const { placement, selectors } = StartOptions.parse(options).taskWorkspaceDelivery
  const { workspace } = placement
  // The recorded effect survives an archive or removal of the checkout.
  if (workspace.kind === 'new-child' && row.worktree_id) {
    return {
      row,
      selectors,
      placement: {
        ...placement,
        workspace: {
          kind: 'worktree' as const,
          selector: `id:${row.worktree_id}`,
          name: createdWorktreeName(row.effects, row.worktree_id) ?? workspace.repoName,
          repoId: workspace.repoId
        }
      }
    }
  }
  return { row, placement, selectors }
}
