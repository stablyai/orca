// PTY binding generation helpers for the thin workspace-layout runtime overlay.

import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import { recordLayoutFallback } from '../../../../shared/workspace-layout/layout-fallback-counters'
import {
  leafShareRef,
  sharedLeafOf
} from '../../../../shared/workspace-layout/persistence/workspace-layout-load-slice'
import { collectLayoutLeafIdsInOrder } from '../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import {
  tabsInOrder,
  type LayoutLeaf,
  type WorkspaceLayout
} from '../../../../shared/workspace-layout/workspace-layout-model'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { PartitionRefs } from './deferred-partition-merge'
import type { PartitionLoad } from './workspace-layout-partition-reload'
import type { RuntimeOverlayStore } from './workspace-layout-runtime-overlay'

export function applyPtyGenerations(
  hostId: WorkspaceSessionPartitionId,
  session: WorkspaceSessionState,
  workspace: WorkspaceLayout,
  store: RuntimeOverlayStore
): WorkspaceLayout {
  const generationOf = store.getPtyBindingGeneration
  if (!generationOf) {
    return workspace
  }
  let nextLeaves: Record<string, LayoutLeaf> | null = null
  for (const tab of tabsInOrder(workspace)) {
    if (tab.kind !== 'terminal') {
      continue
    }
    const storedLayout = session.terminalLayoutsByTabId?.[tab.entityId]
    let storedLeafIds: Set<string> | null = null
    for (const leafId of collectLayoutLeafIdsInOrder(tab.panes.root)) {
      const generation = generationOf.call(store, hostId, leafId)
      if (generation === undefined) {
        continue
      }
      if (storedLayout) {
        storedLeafIds ??= new Set(collectLayoutLeafIdsInOrder(storedLayout.root))
        // Reminted duplicate leaves (leafId !== storedId) do not inherit a binding generation.
        if (!storedLeafIds.has(leafId)) {
          continue
        }
      }
      nextLeaves ??= { ...workspace.leaves }
      const existing = nextLeaves[leafId]
      Object.defineProperty(nextLeaves, leafId, {
        value: existing
          ? { ...existing, ptyGeneration: generation }
          : { ptyGeneration: generation },
        enumerable: true,
        configurable: true,
        writable: true
      })
    }
  }
  return nextLeaves ? { ...workspace, leaves: nextLeaves } : workspace
}

function hasFewerRefsThan(byKey: PartitionRefs['byKey'], limit: number): boolean {
  let count = 0
  for (const refs of byKey.values()) {
    count += refs.size
    if (count >= limit) {
      return false
    }
  }
  return true
}

export function collectGenerationOverlayKeys(
  hostId: WorkspaceSessionPartitionId,
  baseLoad: PartitionLoad,
  store: RuntimeOverlayStore,
  hostGenerations: ReadonlyMap<string, number> | undefined,
  overlaidKeys: Set<string>
): void {
  if (hostGenerations !== undefined && baseLoad.refs) {
    // Closed panes keep their generation entry, so that map can far outgrow the live panes.
    if (hasFewerRefsThan(baseLoad.refs.byKey, hostGenerations.size)) {
      for (const [wsKey, refs] of baseLoad.refs.byKey) {
        for (const ref of refs) {
          const leafId = sharedLeafOf(ref)
          if (leafId !== null && hostGenerations.has(leafId)) {
            overlaidKeys.add(wsKey)
            break
          }
        }
      }
      return
    }
    for (const leafId of hostGenerations.keys()) {
      for (const wsKey of baseLoad.refs.byKey.keysFor(leafShareRef(leafId))) {
        overlaidKeys.add(wsKey)
      }
    }
    return
  }
  recordLayoutFallback('runtime_overlay.unindexed_scan')
  const generationOf = store.getPtyBindingGeneration!
  for (const [wsKey, ws] of Object.entries(baseLoad.loaded.layout.workspaces)) {
    for (const tab of ws.tabs) {
      if (
        tab.kind === 'terminal' &&
        collectLayoutLeafIdsInOrder(tab.panes.root).some(
          (leafId) => generationOf.call(store, hostId, leafId) !== undefined
        )
      ) {
        overlaidKeys.add(wsKey)
        break
      }
    }
  }
}
