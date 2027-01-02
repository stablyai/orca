import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { NestedWorktreeRemovalApproval } from '#shared/worktree/removal/nested-removal'
import type { BroadcastableWindow } from '../../../host/full-window-broadcast-port'
import type { Store } from '../../../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import type { RuntimeWorktreeLifecycleEvent } from '../../../runtime/workspaces/lifecycle/worktree-lifecycle-event'

export type WorktreeRemovalContext = {
  mainWindow: BroadcastableWindow | null
  store: Store
  runtime: OrcaRuntimeService
  options?: {
    onWorktreeLifecycle?: (event: RuntimeWorktreeLifecycleEvent) => void
  }
}

export type RemoveWorktreeArgs = {
  worktreeId: string
  hostId?: ExecutionHostId
  force?: boolean
  approvedNestedWorktrees?: NestedWorktreeRemovalApproval[]
  expectedCheckout?: NestedWorktreeRemovalApproval
  /** Explicit Force Delete only — `force` alone is set by the ordinary confirmation (#11960). */
  allowUnverifiedPtyStop?: boolean
  skipArchive?: boolean
  /** Hash of the shared archive script the user approved; any other content is refused. */
  approvedArchiveHash?: string
  /** The checkout the person was shown (null: no id, not checked); any other is refused. */
  shownCheckoutId?: string | null
  /** Explicit failed-archive waiver; skipArchive bypasses execution, and force grants neither permission. */
  allowFailedArchiveHook?: boolean
  snapshotPruneBatchId?: string
  /** Only unregister a freshly verified absent prunable checkout; keep if a directory reappeared. */
  requireMissingCheckout?: boolean
}
