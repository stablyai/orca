// Apply binding-only changes directly to pane trees and resolve focus like full builds; fall back when direct binding cannot reproduce a build.
// Every tab is compared, not only those the frame rebound: a pane's own binding write can run ahead of the frames, and a build replaces it.

import {
  isPendingPaneStartStatus,
  resolvePtyBoundActiveLeafId
} from '../../../components/terminal-pane/layout/ownership/terminal-layout-active-leaf'
import type { AppState } from '@/store/types'
import { recordDraft } from '@/store/record-transitions/keyed-record-transitions'
import { layoutContainsLeafId } from '../../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import type { PublishedWorkspaceLayout } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import { isDrawnTabHeld } from '../intents/layout-owner-drawn-tab-holds'
import { isTabPaneTreeHeld } from '../intents/layout-owner-pane-tree-holds'

type TerminalLayouts = AppState['terminalLayoutsByTabId']

function sharesATerminal(layout: PublishedWorkspaceLayout): boolean {
  let seen: Set<string> | null = null
  for (const tab of layout.tabs) {
    const panes = tab.terminal?.panes
    if (!panes) {
      continue
    }
    for (const pane of panes) {
      if (!pane.ptyId) {
        continue
      }
      if (!seen) {
        seen = new Set([pane.ptyId])
      } else if (seen.has(pane.ptyId)) {
        return true
      } else {
        seen.add(pane.ptyId)
      }
    }
  }
  return false
}

/** Keep held tabs and return original layouts on no-op. Return null for missing/different pane trees or duplicate terminal bindings that require restore to release one. */
export function terminalLayoutsWithFrameBindings(
  layouts: TerminalLayouts,
  workspace: string,
  frame: PublishedWorkspaceLayout
): TerminalLayouts | null {
  if (sharesATerminal(frame)) {
    return null
  }
  const next = recordDraft(layouts)
  for (const tab of frame.tabs) {
    const panes = tab.terminal?.panes
    if (
      !panes ||
      isTabPaneTreeHeld(tab.entityId) ||
      isDrawnTabHeld(workspace, tab.id) ||
      isDrawnTabHeld(workspace, tab.entityId)
    ) {
      continue
    }
    const current = layouts[tab.entityId]
    if (!current?.root) {
      return null
    }
    const bound = current.ptyIdsByLeafId ?? {}
    let expectedBoundCount = 0
    // A layout whose last binding cleared has no map; the full build writes an empty one.
    let bindingsMatch = current.ptyIdsByLeafId !== undefined
    let pendingLeafIds: Set<string> | undefined
    for (const pane of panes) {
      if (!layoutContainsLeafId(current.root, pane.leafId)) {
        return null
      }
      if (pane.ptyId) {
        expectedBoundCount += 1
      }
      if (bound[pane.leafId] !== pane.ptyId) {
        bindingsMatch = false
      }
      if (isPendingPaneStartStatus(pane.status)) {
        pendingLeafIds ??= new Set()
        pendingLeafIds.add(pane.leafId)
      }
    }
    const isLeafPending = pendingLeafIds
      ? (leafId: string) => pendingLeafIds.has(leafId)
      : undefined
    const boundKeys = Object.keys(bound)
    const exactBindings = bindingsMatch && boundKeys.length === expectedBoundCount
    if (exactBindings) {
      const activeLeafId = resolvePtyBoundActiveLeafId({
        root: current.root,
        activeLeafId: current.activeLeafId,
        ptyIdsByLeafId: bound,
        isLeafPending
      })
      if (
        activeLeafId === current.activeLeafId &&
        (!current.expandedLeafId || layoutContainsLeafId(current.root, current.expandedLeafId))
      ) {
        continue
      }
    }
    const leafIds = new Set(panes.map((pane) => pane.leafId))
    if (
      boundKeys.some((leafId) => !leafIds.has(leafId)) ||
      (current.expandedLeafId && !leafIds.has(current.expandedLeafId))
    ) {
      return null
    }
    const ptyIdsByLeafId = exactBindings
      ? current.ptyIdsByLeafId!
      : Object.fromEntries(panes.flatMap((pane) => (pane.ptyId ? [[pane.leafId, pane.ptyId]] : [])))
    const activeLeafId = resolvePtyBoundActiveLeafId({
      root: current.root,
      activeLeafId: current.activeLeafId,
      ptyIdsByLeafId,
      isLeafPending
    })
    // Selection changes with no bindings drop empty ptyIdsByLeafId during normalization; let a build handle it.
    if (activeLeafId !== current.activeLeafId && expectedBoundCount === 0) {
      return null
    }
    next.set(tab.entityId, { ...current, ptyIdsByLeafId, activeLeafId })
  }
  return next.finish()
}
