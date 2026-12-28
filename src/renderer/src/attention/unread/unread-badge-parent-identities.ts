import type { AppState } from '@/store/types'
import { getLineageAncestorIndex } from '@/components/sidebar/worktree-list/listing/visible-worktree-indexes'
import { selectSidebarLineageParentIdentities } from '@/store/slices/worktrees/metadata/cross-store-lineage-parents'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { getSidebarLineageParentsByIdentity } from '../../../../shared/sidebar-list/lineage/worktree-lineage-projection'
import { getWorktreeHostIdentity } from '../../../../shared/worktree/host-qualified-identity'

/** The parents the sidebar's own hidden-project check walks. */
export function sidebarParentIdentityReader(
  state: AppState
): (identity: string) => string | undefined {
  const parentIdentities = selectSidebarLineageParentIdentities(
    state,
    state.runtimeStatusByEnvironmentId
  )
  if (parentIdentities) {
    return (identity) => parentIdentities.get(identity)
  }
  const parentByIdentity = getSidebarLineageParentsByIdentity(
    state.worktreeLineageById,
    getLineageAncestorIndex(selectWorktreesByRepo(state))
  )
  return (identity) => {
    const parent = parentByIdentity.get(identity)
    return parent && getWorktreeHostIdentity(parent)
  }
}
