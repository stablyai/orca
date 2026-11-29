import type { z } from 'zod'
import type { WorkerStartParams } from '../../../../../../../shared/rpc-contract/orchestration/orchestration-worker-start-params'
import type { BotTaskWorkspaceDelivery } from '../../../../../orchestration/db/worker-dispatch/bot-task-workspace-delivery'
import type { WorkspaceAttachment } from '../../../../../../../shared/worktree/types'

export type WorkerStartInput = z.infer<typeof WorkerStartParams> & {
  /** Set internally when `model`/`effort` were defaulted from `--retry-of`, never supplied by callers. */
  inheritedLaunchPreferences?: boolean
  /** Verified on the bot's host by the task workspace resolver. */
  taskWorkspaceDelivery?: BotTaskWorkspaceDelivery
  taskWorkspaceReference?: WorkspaceAttachment
  taskParentFolder?: `folder:${string}`
}
