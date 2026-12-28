import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import type {
  TerminalLayoutSnapshot,
  TerminalPaneLayoutNode
} from '../../../../../../shared/workspace-layout/terminal-tab-types'
import {
  type PaneCloseKind,
  takePaneCloseIntent,
  takePaneMountFocused
} from '@/runtime/workspace-layout/intents/layout-owner-pane-intents'
import { planTerminalLiveLayoutInsertions } from './terminal-live-layout-reconciliation'
import { terminalLayoutNodeEqual } from '#shared/workspace-layout/terminal-topology/terminal-layout-equality'
import { collectLeafIds } from '../../../../../../shared/workspace-layout/terminal-topology/terminal-pane-layout-tree'
import {
  equalizeLayout,
  layoutContainsLeafId,
  removeLayoutLeaf
} from '#shared/workspace-layout/terminal-topology/terminal-pane-tree'

/** Coalesced frames can replace every mounted leaf. Mount one successor before detaching the last. */
export function detachMovedPane(
  manager: PaneManager,
  paneId: number,
  layout: TerminalLayoutSnapshot,
  hostOwnsPanes: boolean
): boolean {
  if (manager.getPaneCount() === 1) {
    const leaves = collectLeafIds(layout.root)
    const leafId = leaves.find((id) => layout.ptyIdsByLeafId?.[id]) ?? leaves[0]
    const ptyId = leafId && layout.ptyIdsByLeafId?.[leafId]
    if (!leafId || (hostOwnsPanes && !ptyId)) {
      return false
    }
    const replacement = manager.splitPane(paneId, 'vertical', {
      leafId,
      ...(ptyId ? { ptyId } : {}),
      activate: false
    })
    if (!replacement) {
      return false
    }
  }
  return manager.detachPaneForExternalMove(paneId)
}

/** Whether main equalized the panes in the frame that added or dropped one; otherwise a split or close leaves the others' ratios. */
export function frameEqualizedPanes(
  before: TerminalPaneLayoutNode | null,
  after: TerminalPaneLayoutNode | null
): boolean {
  const kept = (root: TerminalPaneLayoutNode | null, other: TerminalPaneLayoutNode | null) =>
    collectLeafIds(root)
      .filter((leafId) => !layoutContainsLeafId(other, leafId))
      .reduce(removeLayoutLeaf, root)
  return (
    after !== null &&
    collectLeafIds(before).length !== collectLeafIds(after).length &&
    !terminalLayoutNodeEqual(kept(before, after), kept(after, before)) &&
    terminalLayoutNodeEqual(after, equalizeLayout(after))
  )
}

/** Draw main’s tree by mounting added panes, attaching main-started terminals and moving existing panes/ratios. Apply requested local closes and drop panes that never attached; other removals wait for main’s notice. Return whether panes changed. */
export function reconcileMountedPanesToLayout(args: {
  tabId: string
  manager: PaneManager
  layout: TerminalLayoutSnapshot
  /** The window's own close of a pane main closed: its terminal, status and pane go. */
  closePane: (paneId: number, leafId: string, kind: PaneCloseKind) => void
  /** A zoomed pane hides its siblings; their shape and ratios wait until it collapses. */
  isExpanded: boolean
  /** Whether the pane is attached to a terminal, whose exit is main's notice of its close. */
  isAttached: (paneId: number) => boolean
  movedToAnotherTab?: (paneId: number, leafId: string) => boolean
}): boolean {
  const { tabId, manager, layout } = args
  const root = layout.root
  if (!root) {
    return false
  }
  const target = new Set(collectLeafIds(root))
  let changed = false

  for (const pane of manager.getPanes()) {
    if (target.has(pane.leafId)) {
      continue
    }
    if (args.movedToAnotherTab?.(pane.id, pane.leafId)) {
      if (detachMovedPane(manager, pane.id, layout, false)) {
        changed = true
      }
      continue
    }
    // A pane that never attached gets no exit notice: main dropping it is the only close it gets.
    const kind =
      takePaneCloseIntent(tabId, pane.leafId) ?? (args.isAttached(pane.id) ? null : 'exit')
    // Keep the last pane until main’s notice brings its missing replacement; never leave an empty tab.
    if (kind && manager.getPanes().length > 1) {
      args.closePane(pane.id, pane.leafId, kind)
      changed = true
    }
  }

  const mounted = manager.getPanes().map((pane) => pane.leafId)
  for (const insertion of planTerminalLiveLayoutInsertions(root, mounted)) {
    const sourcePaneId = manager.getNumericIdForLeaf(insertion.sourceLeafId)
    if (sourcePaneId === null || manager.getNumericIdForLeaf(insertion.newLeafId) !== null) {
      continue
    }
    const ratio =
      insertion.ratio === undefined
        ? undefined
        : insertion.placement === 'before'
          ? 1 - insertion.ratio
          : insertion.ratio
    const ptyId = layout.ptyIdsByLeafId?.[insertion.newLeafId]
    const created = manager.splitPaneAroundLeafIds(
      insertion.sourceLeafIds,
      sourcePaneId,
      insertion.direction,
      {
        leafId: insertion.newLeafId,
        placement: insertion.placement,
        ...(ratio !== undefined && { ratio }),
        // Bound already: the pane attaches to main's terminal; unbound, it waits on main's start.
        ...(ptyId ? { ptyId } : {}),
        // The user's own split here takes keyboard focus; a pane anyone else adds mounts beside.
        ...(takePaneMountFocused(tabId, insertion.newLeafId) ? {} : { activate: false })
      }
    )
    if (created) {
      changed = true
    }
  }

  if (args.isExpanded) {
    return changed
  }
  // Ratios, or another client's move: the same panes move into main's shape, none recreated.
  manager.applyLayoutGeometry(root, true)
  return changed
}
