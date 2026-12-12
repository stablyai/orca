// Test-only oracle check comparing incremental window-graph install results against a full walk.

import { diffJsonValues } from '../../../shared/workspace-layout/layout-cache-oracle-diff'
import type {
  RuntimeLeafRecord,
  RuntimePtyWorktreeRecord
} from '../terminal/records/runtime-terminal-state-records'
import type { ComposedGraphDelta } from '../terminal/surface/incremental-main-surface-composer'
import { verifyIncrementalWindowGraphInstall } from '../terminal/surface/graph-sync-cache-oracle'
import { buildSyncedLeafRecord } from './sync-leaf-record'
import * as windowGraphLeaves from './window-graph-stale-leaves'

/** Verifies skipped bound leaves and patched leavesByPtyId match an independent full walk. */
export function verifyIncrementalInstallAgainstFullWalk(args: {
  graphDelta: ComposedGraphDelta
  candidateLeaves: ReadonlyMap<string, unknown>
  removedLeafKeySet: ReadonlySet<string>
  leavesAfter: ReadonlyMap<string, RuntimeLeafRecord>
  actualLeavesByPtyId: ReadonlyMap<string, readonly RuntimeLeafRecord[]>
  ptysById: ReadonlyMap<string, RuntimePtyWorktreeRecord>
  owns: (worktreeId: string) => boolean
  graphLeafConnected: (ptyId: string | null, worktreeId: string, mainOwns: boolean) => boolean
  isLeafRemountingLivePty: (ptyId: string, incomingPtyIds: Set<string>) => boolean
  getIncomingPtyIds: () => Set<string>
  getLeafKey: (tabId: string, leafId: string) => string
  graphSyncedAt: number
}): void {
  const {
    graphDelta,
    candidateLeaves,
    removedLeafKeySet,
    leavesAfter,
    actualLeavesByPtyId,
    ptysById,
    owns,
    graphLeafConnected,
    isLeafRemountingLivePty,
    getIncomingPtyIds,
    getLeafKey,
    graphSyncedAt
  } = args
  const skippedLeafDiffs: string[] = []
  const checkedKeys = new Set<string>()
  const checkSkipped = (leafKey: string): void => {
    if (
      skippedLeafDiffs.length >= 8 ||
      checkedKeys.has(leafKey) ||
      candidateLeaves.has(leafKey) ||
      removedLeafKeySet.has(leafKey)
    ) {
      return
    }
    checkedKeys.add(leafKey)
    const composed = graphDelta.getComposedLeaf(leafKey)
    const installed = leavesAfter.get(leafKey)
    if (!composed || !installed) {
      skippedLeafDiffs.push(
        `skipped[${JSON.stringify(leafKey)}]: composed=${Boolean(composed)} installed=${Boolean(installed)}`
      )
      return
    }
    const { ptyId, ptyGeneration } = windowGraphLeaves.resolveIncomingLeafPty(
      composed,
      installed,
      false,
      (id) => isLeafRemountingLivePty(id, getIncomingPtyIds())
    )
    const existingPty = ptyId ? ptysById.get(ptyId) : undefined
    const connected = graphLeafConnected(ptyId, composed.worktreeId, owns(composed.worktreeId))
    const rebuilt = buildSyncedLeafRecord({
      leaf: composed,
      existing: installed,
      existingPty,
      ptyId,
      ptyGeneration,
      connected,
      writable: connected,
      graphSyncedAt
    })
    skippedLeafDiffs.push(
      ...diffJsonValues(`skipped[${JSON.stringify(leafKey)}]`, installed, rebuilt)
    )
  }
  for (const leafKey of leavesAfter.keys()) {
    checkSkipped(leafKey)
  }
  for (const leafKey of graphDelta.boundComposedLeaves.keys()) {
    checkSkipped(leafKey)
  }
  for (const group of actualLeavesByPtyId.values()) {
    for (const leaf of group) {
      checkSkipped(getLeafKey(leaf.tabId, leaf.leafId))
    }
  }
  verifyIncrementalWindowGraphInstall({
    leavesAfter,
    actualLeavesByPtyId,
    skippedLeafDiffs,
    getLeafKey
  })
}
