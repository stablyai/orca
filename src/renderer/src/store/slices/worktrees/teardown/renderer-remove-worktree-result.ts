import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { RemoveWorktreeResult } from '../../../../../../shared/worktree/create-types'

/** Preserved branches carry owner host so later force-delete targets the right multi-host repo. */
export type RendererRemoveWorktreeResult = Omit<RemoveWorktreeResult, 'preservedBranch'> & {
  /** A batch may reconcile its scan long after the confirmed host was removed. */
  canPruneScan?: () => boolean
  preservedBranch?: NonNullable<RemoveWorktreeResult['preservedBranch']> & {
    hostId?: ExecutionHostId
    runtimeEnvironmentId?: string
  }
}

export type WorktreeRemovalOutcome =
  | ({ ok: true } & RendererRemoveWorktreeResult)
  | { ok: false; error: string; reasonCode?: 'paired-server-update-required'; superseded?: true }
