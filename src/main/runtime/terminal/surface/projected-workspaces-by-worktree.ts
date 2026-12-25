// Main's projected workspaces by worktree id, built with the projection so a per-workspace read scans no other workspace.

import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { LoadedWorkspaceLayoutRead } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import type { WorkspaceLayout } from '../../../../shared/workspace-layout/workspace-layout-model'

export type ProjectedWorkspace = Pick<LoadedWorkspaceLayoutRead, 'desktopView' | 'facts'> & {
  key: string
  workspace: WorkspaceLayout
}

/** Stored index entry without partition view/facts maps so old map copies are never retained. */
export type ProjectedWorkspaceEntry = {
  key: string
  workspace: WorkspaceLayout
  partitionIndex: number
}

/** The first workspace for each worktree id that its home partition holds, in partition order. */
export function projectedWorkspacesByWorktree(
  partitions: readonly (LoadedWorkspaceLayoutRead | null)[],
  hostIds: readonly WorkspaceSessionPartitionId[],
  routes: ReadonlyMap<string, WorkspaceSessionPartitionId | null>
): Map<string, ProjectedWorkspaceEntry> {
  const indexed = new Map<string, ProjectedWorkspaceEntry>()
  partitions.forEach((partition, partitionIndex) => {
    for (const [key, workspace] of Object.entries(partition?.layout.workspaces ?? {})) {
      if (
        partition &&
        routes.get(key) === hostIds[partitionIndex] &&
        !indexed.has(workspace.worktreeId)
      ) {
        indexed.set(workspace.worktreeId, { key, workspace, partitionIndex })
      }
    }
  })
  return indexed
}
