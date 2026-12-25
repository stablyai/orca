import type { TabDropZone } from './tab-drag-data'

type PaneRect = { left: number; top: number; width: number; height: number }

// Tab pills end above the body and click drift measures 12-18px, so a drifted click stays in this band.
const TAB_STRIP_PULL_OUT_PX = 18

export function resolveDropZone(
  rect: { left: number; top: number; width: number; height: number },
  point: { x: number; y: number }
): TabDropZone {
  const localX = point.x - rect.left
  const localY = point.y - rect.top
  const edgeWidthThreshold = rect.width * 0.1
  const edgeHeightThreshold = rect.height * 0.1
  const splitWidthThreshold = rect.width / 3

  // Keep a center merge zone and favor horizontal splits so nested layouts have stable drop targets.
  if (
    localX > edgeWidthThreshold &&
    localX < rect.width - edgeWidthThreshold &&
    localY > edgeHeightThreshold &&
    localY < rect.height - edgeHeightThreshold
  ) {
    return 'center'
  }

  if (localX < splitWidthThreshold) {
    return 'left'
  }
  if (localX > splitWidthThreshold * 2) {
    return 'right'
  }
  return localY < rect.height / 2 ? 'up' : 'down'
}

/** Outer band of a split pane's body where drags open another split. */
export function resolvePaneColumnEdgeZone(
  panelRect: PaneRect,
  bodyRect: PaneRect,
  point: { x: number; y: number },
  isDragSourcePane: boolean
): Exclude<TabDropZone, 'center'> | null {
  // Everything above the measured body is the tab strip, reserved for reordering.
  const splitZoneTop = bodyRect.top + (isDragSourcePane ? TAB_STRIP_PULL_OUT_PX : 0)
  if (point.y < splitZoneTop || bodyRect.height <= 0) {
    return null
  }

  const localX = point.x - panelRect.left
  const horizontalEdge = panelRect.width * 0.2

  if (localX < horizontalEdge) {
    return 'left'
  }
  if (localX > panelRect.width - horizontalEdge) {
    return 'right'
  }

  const bodyLocalY = point.y - bodyRect.top
  const verticalEdge = bodyRect.height * 0.2

  if (bodyLocalY < verticalEdge) {
    return 'up'
  }
  if (bodyLocalY > bodyRect.height - verticalEdge) {
    return 'down'
  }
  return null
}

export type PaneColumnSplitTarget = {
  groupId: string
  zone: Exclude<TabDropZone, 'center'>
}
