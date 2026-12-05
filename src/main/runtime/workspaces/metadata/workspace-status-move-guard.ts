import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import type { HostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import { DEFAULT_WORKSPACE_STATUS_ID } from '../../../../shared/workspace/status/workspace-statuses'
import type { RuntimeStore } from '../../construction/runtime-store-contract'

/** Drops a status move planned from a status that has since changed, so a newer manual move stands;
 *  the update's other fields still write. Call with no await before the store write. */
export function dropStaleWorkspaceStatusMove(
  store: Pick<RuntimeStore, 'getWorktreeMeta' | 'getWorktreeMetaForHost'>,
  target: HostWorktreeTarget,
  ifWorkspaceStatus: string | undefined,
  updates: Partial<WorktreeMeta>
): void {
  if (ifWorkspaceStatus === undefined) {
    return
  }
  // No fallback to the unqualified row when the scoped lookup misses: it may be another host's.
  const saved = store.getWorktreeMetaForHost
    ? store.getWorktreeMetaForHost(target.id, target.hostId)
    : store.getWorktreeMeta(target.id)
  if ((saved?.workspaceStatus ?? DEFAULT_WORKSPACE_STATUS_ID) !== ifWorkspaceStatus) {
    delete updates.workspaceStatus
  }
}
