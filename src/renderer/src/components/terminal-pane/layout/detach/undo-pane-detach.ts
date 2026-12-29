import { useAppStore } from '@/store/index'
import {
  collectLayoutLeafIdsInOrder,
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

/** Call before a pane gets a tab of its own; the result puts it back when that tab can't move on. */
export function undoPaneDetach({
  source,
  root,
  ...pane
}: {
  source: Tab
  root: TerminalPaneLayoutNode
} & Pick<Parameters<typeof moveTerminalPaneToTab>[0], 'leafId' | 'preview'> & {
    ptyId: string | null
  }): (detachedTabId: string) => void {
  const spot = paneSpotIn(root, pane.leafId)
  return (detachedTabId) => {
    const tabs = useAppStore.getState().unifiedTabsByWorktree[source.worktreeId]
    const detached = tabs?.find((tab) => tab.id === detachedTabId)
    const target = tabs?.find((tab) => tab.id === source.id)
    const { ptyId } = pane
    if (spot && ptyId && detached && target) {
      moveTerminalPaneToTab({ ...pane, ...spot, ptyId, source: detached, target })
    }
  }
}
