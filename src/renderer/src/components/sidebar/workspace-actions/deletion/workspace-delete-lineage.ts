import type { WorktreeLineage } from '../../../../../../shared/worktree/lineage-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { getProjectedWorktreeLineageChildrenByParentId } from '../../../../../../shared/sidebar-list/lineage/worktree-lineage-projection'
import { lineageStoreKeyOfRow } from '../../../../../../shared/worktree/lineage/cross-store-lineage-resolution'
import {
  getWorktreeHostIdentity,
  type HostScopedWorktreeKey
} from '../../../../../../shared/worktree/host-qualified-identity'

type WorkspaceDeleteLineage = {
  directChildren: Worktree[]
  descendants: Worktree[]
  deleteAllTargets: Worktree[]
  /** Each delete-all child's nearest lineage ancestor among the delete-all targets, by host identity. */
  lineageParentIdentityByIdentity: Map<HostScopedWorktreeKey, HostScopedWorktreeKey>
}

export function getWorkspaceDeleteLineageRecord(
  worktree: Worktree,
  lineageById: Record<string, WorktreeLineage>
): WorktreeLineage | null | undefined {
  const projected = lineageById[worktree.id]
  const inline = (worktree as Worktree & { lineage?: WorktreeLineage | null }).lineage
  return projected?.worktreeInstanceId === worktree.instanceId ? projected : inline
}

export function getWorkspaceDeleteLineage(
  parent: Worktree,
  worktrees: readonly Worktree[],
  lineageById: Record<string, WorktreeLineage>
): WorkspaceDeleteLineage {
  // Lineage IDs omit hosts; prefer the parent’s host so descendant deletion cannot reach another machine.
  // A row known to live in another store is never a delete target, even when it nests; unknown owners keep the host rule.
  const parentStoreKey = lineageStoreKeyOfRow(parent)
  const worktreeById = new Map<string, Worktree>()
  for (const worktree of worktrees) {
    const storeKey = lineageStoreKeyOfRow(worktree)
    if (parentStoreKey !== undefined && storeKey !== undefined && storeKey !== parentStoreKey) {
      continue
    }
    const claimed = worktreeById.get(worktree.id)
    if (claimed && claimed.hostId === parent.hostId && worktree.hostId !== parent.hostId) {
      continue
    }
    worktreeById.set(worktree.id, worktree)
  }
  const lineageForSelectedRows: Record<string, WorktreeLineage> = {}
  for (const worktree of worktreeById.values()) {
    const lineage = getWorkspaceDeleteLineageRecord(worktree, lineageById)
    if (lineage) {
      lineageForSelectedRows[worktree.id] = lineage
    }
  }
  const childrenByParentId = getProjectedWorktreeLineageChildrenByParentId(
    lineageForSelectedRows,
    worktreeById
  )

  const descendants: Worktree[] = []
  const childFirstTargets: Worktree[] = []
  const lineageParentIdentityByIdentity = new Map<HostScopedWorktreeKey, HostScopedWorktreeKey>()
  const visiting = new Set<string>()
  const emitted = new Set<string>([parent.id])

  const visit = (worktreeId: string, deleteParentIdentity: HostScopedWorktreeKey): void => {
    if (visiting.has(worktreeId)) {
      return
    }
    visiting.add(worktreeId)
    const children = childrenByParentId.get(worktreeId) ?? []
    for (const child of children) {
      if (emitted.has(child.id)) {
        continue
      }
      emitted.add(child.id)
      descendants.push(child)
      if (child.isMainWorktree) {
        visit(child.id, deleteParentIdentity)
        continue
      }
      const childIdentity = getWorktreeHostIdentity(child)
      lineageParentIdentityByIdentity.set(childIdentity, deleteParentIdentity)
      visit(child.id, childIdentity)
      childFirstTargets.push(child)
    }
    visiting.delete(worktreeId)
  }

  visit(parent.id, getWorktreeHostIdentity(parent))

  return {
    directChildren: childrenByParentId.get(parent.id) ?? [],
    descendants,
    // Delete nested children first so Git cannot remove them as untracked content under the parent.
    deleteAllTargets: [...childFirstTargets, parent],
    lineageParentIdentityByIdentity
  }
}
