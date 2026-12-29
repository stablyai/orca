import { useAppStore } from '@/store/index'
import { sendLayoutCommandToOwner } from '@/runtime/workspace-layout/commands/layout-owner-command'
import { changedSplitRatios } from '#shared/workspace-layout/tab-groups/split-ratio-intents'
import {
  collectLayoutLeafIdsInOrder,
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
      moveTerminalPaneToTab({
        ...pane,
        ...spot,
        ptyId,
        source: detached,
        target,
        onMoved: () => restoreRatios(target, root)
      })
    }
  }
}
