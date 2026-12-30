import { useAppStore } from '@/store/index'
import { selectActiveTabForWorktree } from '@/store/slices/tabs/active-tab-selection'
import { sendLayoutCommandToOwner } from '@/runtime/workspace-layout/commands/layout-owner-command'
import { changedSplitRatios } from '#shared/workspace-layout/tab-groups/split-ratio-intents'
import {
  collectLayoutLeafIdsInOrder,
  removeLayoutLeaves,
  samePanesIgnoringRatios,
  type PaneSide
} from '#shared/workspace-layout/terminal-topology/terminal-pane-tree'
import type { TerminalPaneLayoutNode } from '#shared/workspace-layout/terminal-tab-types'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import { moveTerminalPaneToTab } from './move-terminal-pane-to-tab'

type PaneSpot = { targetLeafId: string; side: PaneSide }

/** Beside which pane a split pane sits; the nearest one when several share its other side. */
function paneSpotIn(node: TerminalPaneLayoutNode, leafId: string): PaneSpot | null {
  if (node.type === 'leaf') {
    return null
  }
  const { direction, first, second } = node
  const isFirst = first.type === 'leaf' && first.leafId === leafId
  if (isFirst || (second.type === 'leaf' && second.leafId === leafId)) {
    const besides = collectLayoutLeafIdsInOrder(isFirst ? second : first)
    const [before, after] =
      direction === 'vertical' ? (['left', 'right'] as const) : (['top', 'bottom'] as const)
    return { targetLeafId: besides.at(isFirst ? 0 : -1)!, side: isFirst ? before : after }
  }
  return paneSpotIn(first, leafId) ?? paneSpotIn(second, leafId)
}

/** A pane joins a tab at half its neighbour's size; the same panes again get their sizes back. */
function restoreRatios({ worktreeId, id, entityId }: Tab, root: TerminalPaneLayoutNode): void {
  const now = useAppStore.getState().terminalLayoutsByTabId[entityId]?.root
  const ratios = now && samePanesIgnoringRatios(root, now) ? changedSplitRatios(now, root) : []
  if (ratios.length > 0) {
    const nothing = () => {}
    sendLayoutCommandToOwner(
      worktreeId,
      { type: 'setPaneRatios', tabId: id, ratios },
      { apply: nothing, asToday: nothing, refused: nothing }
    )
  }
}

/** Puts the pane back without showing it. */
const unseen: Parameters<typeof moveTerminalPaneToTab>[0]['preview'] = {
  commit: (_tab, forgetFocus) => forgetFocus(),
  confirm: () => false,
  restore: () => {}
}

/** Call before a pane gets a tab of its own; the result puts it back when that tab can't move on. */
export function undoPaneDetach({
  source,
  root,
  ...pane
}: {
  source: Tab
  root: TerminalPaneLayoutNode
} & Pick<Parameters<typeof moveTerminalPaneToTab>[0], 'leafId' | 'preview'>): (
  detachedTabId: string
) => void {
  return (detachedTabId) => {
    const state = useAppStore.getState()
    const { terminalLayoutsByTabId: layouts, unifiedTabsByWorktree } = state
    const tabs = unifiedTabsByWorktree[source.worktreeId]
    const detached = tabs?.find((tab) => tab.id === detachedTabId)
    const target = tabs?.find((tab) => tab.id === source.id)
    if (!detached || !target) {
      return
    }
    // The detach may have given the pane a terminal the drag did not start with.
    const ptyId = layouts[detached.entityId]?.ptyIdsByLeafId?.[pane.leafId]
    // Its old neighbour may have closed since.
    const open = new Set(collectLayoutLeafIdsInOrder(layouts[target.entityId]?.root))
    const closed = collectLayoutLeafIdsInOrder(root).filter(
      (leafId) => leafId !== pane.leafId && !open.has(leafId)
    )
    const remaining = removeLayoutLeaves(root, new Set(closed))
    const spot = remaining && paneSpotIn(remaining, pane.leafId)
    if (spot && ptyId) {
      const shown =
        state.activeWorktreeId === source.worktreeId &&
        selectActiveTabForWorktree(state, source.worktreeId)
      moveTerminalPaneToTab({
        ...pane,
        ...spot,
        ptyId,
        source: detached,
        target,
        // A tab picked while the move was pending stays in front.
        preview: shown === detached || shown === target ? pane.preview : unseen,
        onMoved: () => restoreRatios(target, remaining)
      })
    }
  }
}
