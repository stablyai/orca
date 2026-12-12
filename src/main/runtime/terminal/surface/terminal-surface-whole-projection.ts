// Whole-partition terminal surface projection fallback when spilled local tabs or duplicate tab IDs prevent per-workspace caching.

import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type {
  RuntimeSyncedLeaf,
  RuntimeSyncedTab
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { LoadedWorkspaceLayoutRead } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import type { WorkspaceLayout } from '../../../../shared/workspace-layout/workspace-layout-model'
import { projectRuntimeSurfaces } from '../records/runtime-leaf-record-projection'
import {
  collectWorkspacePaneFacts,
  toRuntimeSyncedLeaves,
  type MainPaneFacts
} from './terminal-surface-workspaces'
import { pairedRuntimeHostOfBinding, spilledTerminalTab } from './terminal-surface-routing'

export type WholePartitionSurfaces = {
  tabs: RuntimeSyncedTab[]
  leaves: RuntimeSyncedLeaf[]
  worktreeIds: ReadonlySet<string>
  paneFacts: ReadonlyMap<string, MainPaneFacts>
}

export function projectWholePartitionSurfaces(
  hostIds: readonly WorkspaceSessionPartitionId[],
  loaded: readonly (LoadedWorkspaceLayoutRead | null)[],
  routes: ReadonlyMap<string, WorkspaceSessionPartitionId | null>,
  generatedTitlesEnabled: boolean
): WholePartitionSurfaces {
  const partitions: LoadedWorkspaceLayoutRead[] = []
  const worktreeIds = new Set<string>()
  const paneFacts = new Map<string, MainPaneFacts>()
  const held = { tabIds: new Set<string>(), ptyIds: new Set<string>() }
  const index = (
    partition: LoadedWorkspaceLayoutRead,
    workspaces: Record<string, WorkspaceLayout>
  ) => {
    for (const workspace of Object.values(workspaces)) {
      worktreeIds.add(workspace.worktreeId)
      for (const [paneKey, facts] of collectWorkspacePaneFacts(workspace, held)) {
        paneFacts.set(paneKey, facts)
      }
    }
    partitions.push({ ...partition, layout: { ...partition.layout, workspaces } })
  }
  const spills: [LoadedWorkspaceLayoutRead, WorkspaceLayout][] = []
  hostIds.forEach((hostId, at) => {
    const partition = loaded[at]
    if (!partition) {
      return
    }
    if (parseExecutionHostId(hostId)?.kind === 'runtime') {
      // A paired server's own workspaces stay the window's; only a local one's spilled rows count.
      for (const [key, workspace] of Object.entries(partition.layout.workspaces)) {
        if (routes.get(key) === LOCAL_EXECUTION_HOST_ID) {
          spills.push([partition, workspace])
        }
      }
      return
    }
    // Only the owning partition's copy counts; a stray copy elsewhere is not a second pane.
    index(
      partition,
      Object.fromEntries(
        Object.entries(partition.layout.workspaces).filter(([key]) => routes.get(key) === hostId)
      )
    )
  })
  // After every owner: a tab or terminal the local partition also holds is indexed once, there.
  for (const [partition, workspace] of spills) {
    const tabs = workspace.tabs.filter((tab) =>
      spilledTerminalTab(
        workspace,
        tab,
        held,
        (ptyId) => pairedRuntimeHostOfBinding(ptyId) !== null
      )
    )
    if (tabs.length > 0) {
      index(partition, { [workspace.worktreeId]: { ...workspace, tabs } })
    }
  }
  const projected = projectRuntimeSurfaces(partitions, generatedTitlesEnabled)
  return {
    tabs: [...projected.tabs.values()],
    leaves: toRuntimeSyncedLeaves(projected),
    worktreeIds,
    paneFacts
  }
}

/** Bounded log of incrementally touched worktree IDs between full surface recomputes. */
export class SurfaceRevisionLog {
  private revision = 0
  private fullRevision = 0
  private entries: { revision: number; worktreeIds: readonly string[] }[] = []

  now(): number {
    return this.revision
  }

  recordFull(): void {
    this.fullRevision = ++this.revision
    this.entries = []
  }

  recordIncremental(worktreeIds: readonly string[]): void {
    this.revision++
    if (worktreeIds.length === 0) {
      return
    }
    this.entries.push({ revision: this.revision, worktreeIds })
    if (this.entries.length > 64) {
      this.entries.shift()
      this.fullRevision = this.entries[0]!.revision - 1
    }
  }

  changedSince(sinceRevision: number): ReadonlySet<string> | null {
    if (sinceRevision < this.fullRevision) {
      return null
    }
    const changed = new Set<string>()
    for (const entry of this.entries) {
      if (entry.revision > sinceRevision) {
        for (const worktreeId of entry.worktreeIds) {
          changed.add(worktreeId)
        }
      }
    }
    return changed
  }
}
