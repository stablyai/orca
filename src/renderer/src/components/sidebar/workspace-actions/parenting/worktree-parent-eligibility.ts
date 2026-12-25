import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import type { WorktreeLineage } from '../../../../../../shared/worktree/lineage-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import {
  getCyclicProjectedWorktreeLineageIds,
  getLineageRenderInfo,
  type SidebarLineageParentIdentities
} from '../../../../../../shared/sidebar-list/lineage/worktree-lineage-projection'

type ParentEligibilityArgs = {
  child: Worktree
  candidateParent: Worktree
  lineageById: Record<string, WorktreeLineage>
  worktreeMap: ReadonlyMap<string, Worktree>
  parentIdentities?: SidebarLineageParentIdentities
  cyclicLineageIds?: ReadonlySet<string>
}

export function canAssignWorktreeParent({
  child,
  candidateParent,
  lineageById,
  worktreeMap,
  parentIdentities,
  cyclicLineageIds: precomputedCyclicLineageIds
}: ParentEligibilityArgs): boolean {
  if (child.id === candidateParent.id) {
    return false
  }

  const cyclicLineageIds =
    precomputedCyclicLineageIds ?? getCyclicProjectedWorktreeLineageIds(lineageById, worktreeMap)
  // A second drop can move back to the saved parent while the first is still pending.
  if (parentIdentities) {
    if (
      parentIdentities.get(getWorktreeHostIdentity(child)) ===
      getWorktreeHostIdentity(candidateParent)
    ) {
      return false
    }
  } else {
    const childLineage = getLineageRenderInfo(child, lineageById, worktreeMap, cyclicLineageIds)
    if (childLineage.state === 'valid' && childLineage.parent.id === candidateParent.id) {
      return false
    }
  }

  let current: Worktree | undefined = candidateParent
  const visited = new Set<string>()
  while (current) {
    if (visited.has(current.id) || cyclicLineageIds.has(current.id)) {
      return false
    }
    visited.add(current.id)
    if (current.id === child.id) {
      return false
    }
    const lineageInfo = getLineageRenderInfo(current, lineageById, worktreeMap, cyclicLineageIds)
    // Ignore stale-instance edges for filtering; the backend remains the final cycle guard.
    current = lineageInfo.state === 'valid' ? lineageInfo.parent : undefined
  }

  return true
}
