// Apply binding-only changes directly to pane trees and resolve focus like full builds; fall back when direct binding cannot reproduce a build.
// Every tab is compared, not only those the frame rebound: a pane's own binding write can run ahead of the frames, and a build replaces it.

import { oracleFlakeLog } from '../../../../../shared/temp-oracle-flake-log'
import { resolvePtyBoundActiveLeafId } from '../../../components/terminal-pane/layout/ownership/terminal-layout-active-leaf'
import type { AppState } from '@/store/types'
import { recordDraft } from '@/store/record-transitions/keyed-record-transitions'
import { layoutContainsLeafId } from '../../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import type { PublishedWorkspaceLayout } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import { isDrawnTabHeld } from '../intents/layout-owner-drawn-tab-holds'
import { isTabPaneTreeHeld } from '../intents/layout-owner-pane-tree-holds'

type TerminalLayouts = AppState['terminalLayoutsByTabId']

function sharesATerminal(layout: PublishedWorkspaceLayout): boolean {
  const ptyIds = layout.tabs.flatMap((tab) =>
    (tab.terminal?.panes ?? []).flatMap((pane) => (pane.ptyId ? [pane.ptyId] : []))
  )
  return new Set(ptyIds).size !== ptyIds.length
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
    const bound = current?.ptyIdsByLeafId ?? {}
    // A layout whose last binding cleared has no map; the full build writes an empty one.
    if (current?.ptyIdsByLeafId && panes.every((pane) => bound[pane.leafId] === pane.ptyId)) {
      continue
    }
    const leafIds = new Set(panes.map((pane) => pane.leafId))
    if (
      !current?.root ||
      panes.some((pane) => !layoutContainsLeafId(current.root, pane.leafId)) ||
      Object.keys(bound).some((leafId) => !leafIds.has(leafId))
    ) {
      return null
    }
    const ptyIdsByLeafId = Object.fromEntries(
      panes.flatMap((pane) => (pane.ptyId ? [[pane.leafId, pane.ptyId]] : []))
    )
    const activeLeafId = resolvePtyBoundActiveLeafId({
      root: current.root,
      activeLeafId: current.activeLeafId,
      ptyIdsByLeafId
    })
    // TEMP(oracle-flake)
    oracleFlakeLog({
      k: 'rebind',
      tab: tab.entityId,
      before: current.ptyIdsByLeafId,
      after: ptyIdsByLeafId
    })
    next.set(tab.entityId, { ...current, ptyIdsByLeafId, activeLeafId })
  }
  return next.finish()
}
