import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import type { HostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import { DEFAULT_WORKSPACE_STATUS_ID } from '../../../../shared/workspace/status/workspace-statuses'
import type { RuntimeStore } from '../../construction/runtime-store-contract'

/** Keeps a newer manual move: drops only the status from a move planned before it; call with no await before the write. */
export function dropStaleWorkspaceStatusMove(
  store: Pick<RuntimeStore, 'peekWorktreeMetaForHost'>,
  target: HostWorktreeTarget,
  ifWorkspaceStatus: string | undefined,
  updates: Partial<WorktreeMeta>
): void {
  if (ifWorkspaceStatus === undefined) {
    return
  }
  // Read-only and host-scoped: no legacy-row migration, never another host's row.
  const saved = store.peekWorktreeMetaForHost?.(target.id, target.hostId)
  if ((saved?.workspaceStatus ?? DEFAULT_WORKSPACE_STATUS_ID) !== ifWorkspaceStatus) {
    delete updates.workspaceStatus
  }
}
