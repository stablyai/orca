import type { WorktreeForceDeleteReason } from '../../../../../../shared/worktree/removal/removal'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'

export type WorkspaceSpaceDeleteState = {
  isDeleting: boolean
  executionHostId?: ExecutionHostId | null
  error: string | null
  canForceDelete: boolean
  forceDeleteReason: WorktreeForceDeleteReason | null
  /** The store row is passed through unchanged; these keep a decided refusal's text raw. */
  attemptId?: number
  sessionRefusal?: boolean
  canWaiveArchiveHook?: boolean
}

export type WorkspaceGitRefreshState = {
  isRefreshing: boolean
  error: string | null
}
