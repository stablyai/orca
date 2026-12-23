import { getTabGroupBodyRect } from '@/components/tab-group/drag/tab-group-panel-split-target'
import { paneDropRect, resolveDropZone } from '@/lib/pane-manager/pane-layout/pane-drag-pointer'
import { smartPaneSplitSide } from '@/lib/pane-manager/pane-layout/smart-pane-split'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import type {
  TerminalLayoutSnapshot,
  TerminalPaneLayoutNode
} from '../../../../../../shared/workspace-layout/terminal-tab-types'

type PaneBox = { leafId: string; rect: DOMRect }

/** A quick drop on an inactive tab needs its saved geometry before the panes are visible. */
function paneBoxes(node: TerminalPaneLayoutNode, rect: DOMRect, boxes: PaneBox[]): void {
  if (node.type === 'leaf') {
    boxes.push({ leafId: node.leafId, rect })
    return
  }
  const { left, top, width, height } = rect
  const ratio = node.ratio ?? 0.5
  const vertical = node.direction === 'vertical'
  const w = vertical ? width * ratio : width
  const h = vertical ? height : height * ratio
  paneBoxes(node.first, new DOMRect(left, top, w, h), boxes)
  paneBoxes(
    node.second,
    vertical
      ? new DOMRect(left + w, top, width - w, height)
      : new DOMRect(left, top + h, width, height - h),
    boxes
  )
}

export function terminalPaneDropPlacement(
  tab: Tab,
  layout: TerminalLayoutSnapshot,
  point?: { x: number; y: number }
) {
  const panel = getTabGroupBodyRect(tab.groupId, tab.worktreeId)
  if (!layout.root || !panel || layout.expandedLeafId) {
    return null
  }
  const boxes: PaneBox[] = []
  paneBoxes(layout.root, panel, boxes)
  const root = document.querySelector<HTMLElement>(
    `.terminal-pane-root[data-terminal-tab-id="${CSS.escape(tab.entityId)}"]`
  )
  if (root?.checkVisibility({ visibilityProperty: true })) {
    const mounted = new Map(
      Array.from(
        root.querySelectorAll<HTMLElement>('.pane[data-leaf-id]'),
        (pane) => [pane.dataset.leafId, pane.getBoundingClientRect()] as const
      )
    )
    for (const box of boxes) {
      const actual = mounted.get(box.leafId)
      if (actual?.width && actual.height) {
        box.rect = actual
      }
    }
  }

  let best: {
    targetLeafId: string
    rect: DOMRect
    side: ReturnType<typeof resolveDropZone>
  } | null = null
  let area = 0
  for (const { leafId, rect } of boxes) {
    if (
      point &&
      (point.x < rect.left || point.x > rect.right || point.y < rect.top || point.y > rect.bottom)
    ) {
      continue
    }
    const side = point ? resolveDropZone(point.x, point.y, rect) : smartPaneSplitSide(rect)
    const half = paneDropRect(rect, side)
    if (half.width < 50 || half.height < 50) {
      continue
    }
    const size = half.width * half.height
    if (size > area || (size === area && leafId === layout.activeLeafId)) {
      best = { targetLeafId: leafId, side, rect: half }
      area = size
    }
  }
  return best
}
