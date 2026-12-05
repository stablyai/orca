import {
  getLineageChildrenByParentIdentity,
  getLineageChildWorktree
} from '../../../../../shared/folder-workspace-child-worktrees'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import type {
  WorkspaceLineage,
  WorktreeLineage
} from '../../../../../shared/worktree/lineage-types'
import type { Worktree } from '../../../../../shared/worktree/types'

/** Worktrees reachable from the folder workspace, so a pick can't drop the new one out of it. */
export function getFolderWorkspaceSubtreeIds(
  folderWorkspaceId: string,
  workspaceLineageByChildKey: Readonly<Record<string, WorkspaceLineage>>,
  worktreeLineageById: Record<string, WorktreeLineage>,
  worktreeById: Map<string, Worktree>
): Set<string> {
  const folderKey = folderWorkspaceKey(folderWorkspaceId)
  const rootIds = new Set<string>()
  for (const lineage of Object.values(workspaceLineageByChildKey)) {
    if (lineage.parentWorkspaceKey !== folderKey) {
      continue
    }
    // Exclude archived/instance-stale parents whose subtree the folder view cannot show.
    const rootWorktree = getLineageChildWorktree(lineage, worktreeById)
    if (rootWorktree) {
      rootIds.add(rootWorktree.id)
    }
  }

  const subtreeIds = new Set(rootIds)
  for (const children of getLineageChildrenByParentIdentity(
    worktreeLineageById,
    worktreeById,
    rootIds
  ).values()) {
    for (const child of children) {
      subtreeIds.add(child.id)
    }
  }
  return subtreeIds
}
