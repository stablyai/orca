import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type {
  NestedWorkspaceProcessesRefusal,
  WorkspaceProcess
} from '../../../../../../shared/worktree/removal/workspace-processes-refusal'
import type { WorktreeForceDeleteReason } from '../../../../../../shared/worktree/removal/removal'
import type { Worktree } from '../../../../../../shared/worktree/types'

export type WorktreeDeleteState = {
  isDeleting: boolean
  phase?: 'deleting' | 'queued'
  executionHostId?: ExecutionHostId | null
  error: string | null
  canForceDelete: boolean
  forceDeleteReason: WorktreeForceDeleteReason | null
  lockReason?: string | null
  /** The removal was refused by a failed archive hook, so "Delete anyway" is offered (#19334). */
  canWaiveArchiveHook?: boolean
  /** Processes outside Orca's terminals the host refused over; a retry may stop exactly these. */
  workspaceProcesses?: WorkspaceProcess[]
  /** Where a nested delete stopped, so the toast can name it and the branches already kept. */
  workspaceProcessesNested?: NestedWorkspaceProcessesRefusal
}

export type WorktreeDeleteStateTarget = Pick<Worktree, 'id' | 'hostId'>

/** True once the row's own removal has started; a queued row still owns its terminals and may stay. */
export function hasWorktreeTeardownStarted(state: WorktreeDeleteState | undefined): boolean {
  return state?.isDeleting === true && state.phase !== 'queued'
}
