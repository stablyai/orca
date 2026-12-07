import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { worktreeIdsEqual } from '../../../../shared/worktree/id'
import { indexPersistedPtyWorktreeBindings } from '../identity/runtime-worktree-binding-index'
import type {
  RuntimeLeafRecord,
  RuntimePtyWorktreeRecord
} from '../records/runtime-terminal-state-records'
import type { PtyPane } from '../surface/pty-pane-query'
import {
  ptyHoldsRecordedSurface,
  type PtySurfaceTopology
} from '../surface/pty-recorded-surface-topology'

export type WorktreeSleepOrphanInputs = {
  listWorkspaceId: string
  livePtyIds: ReadonlySet<string>
  ptysById: ReadonlyMap<string, RuntimePtyWorktreeRecord>
  session: WorkspaceSessionState | null
  mobileTabs: RuntimeMobileSessionTabsSnapshot['tabs'] | undefined
  topology: PtySurfaceTopology
  getLeavesForPty: (ptyId: string) => readonly RuntimeLeafRecord[]
  paneOfPty: (pty: RuntimePtyWorktreeRecord | null | undefined) => PtyPane
  mainHoldsTerminal: (ptyId: string) => boolean
}

function isOrphanedWorktreePtyForSleep(
  inputs: WorktreeSleepOrphanInputs,
  ptyId: string,
  persistedWorktreeByPtyId: ReadonlyMap<string, string>
): boolean {
  const { listWorkspaceId } = inputs
  if (
    inputs.getLeavesForPty(ptyId).some((leaf) => worktreeIdsEqual(leaf.worktreeId, listWorkspaceId))
  ) {
    return false
  }
  const pty = inputs.ptysById.get(ptyId)
  if (pty && ptyHoldsRecordedSurface(ptyId, inputs.paneOfPty(pty), inputs.topology)) {
    return false
  }
  if (ORCA_LAYOUT_OWNER_IS_MAIN) {
    return !inputs.mainHoldsTerminal(ptyId)
  }
  const persistedWorktreeId = persistedWorktreeByPtyId.get(ptyId)
  if (persistedWorktreeId && worktreeIdsEqual(persistedWorktreeId, listWorkspaceId)) {
    return false
  }
  return !(inputs.mobileTabs ?? []).some(
    (tab) =>
      tab.type === 'terminal' &&
      (tab.ptyId === ptyId || tab.parentLayout?.ptyIdsByLeafId?.[tab.leafId] === ptyId)
  )
}

export function partitionWorktreeSleepPtys(inputs: WorktreeSleepOrphanInputs): {
  wakeablePtyIds: Set<string>
  orphanedPtyIds: Set<string>
} {
  const persistedWorktreeByPtyId = indexPersistedPtyWorktreeBindings(inputs.session)
  const wakeablePtyIds = new Set<string>()
  const orphanedPtyIds = new Set<string>()
  for (const ptyId of inputs.livePtyIds) {
    if (isOrphanedWorktreePtyForSleep(inputs, ptyId, persistedWorktreeByPtyId)) {
      orphanedPtyIds.add(ptyId)
    } else {
      wakeablePtyIds.add(ptyId)
    }
  }
  return { wakeablePtyIds, orphanedPtyIds }
}
