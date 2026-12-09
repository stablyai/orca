import type { DragEndEvent, DragMoveEvent, DragOverEvent } from '@dnd-kit/core'
import type {
  TabGroup,
  TabGroupLayoutNode
} from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { isPaneColumnSplitDropNoOp } from '../../../../../shared/workspace-layout/tab-groups/pane-column-split-drop-no-op'
import {
  resolvePaneColumnEdgeZone,
  TAB_GROUP_TAB_STRIP_HEIGHT_PX,
  type PaneColumnSplitTarget
} from './tab-drop-zone'
import {
  canDropTabIntoPaneBody,
  isPaneDropData,
  isTabDragData,
  type TabDragItemData
} from './tab-drag-data'
import {
  isDesktopCreatedTabInFrameDrawnServerWorkspace,
  serverTabCount
} from '@/store/workspace-layout/frames/frame-drawn-desktop-created-tabs'

export type TabGroupPanelGeometryEntry = {
  groupId: string
  /** The whole group, side tab panel included: decides which group the pointer is over. */
  panelRect: DOMRect
  /** The group up to its body's right edge: where split edge zones are measured. */
  splitRect: DOMRect
  bodyRect: DOMRect
}

export type TabGroupPanelGeometrySnapshot = {
  entries: TabGroupPanelGeometryEntry[]
  byGroupId: Map<string, TabGroupPanelGeometryEntry>
}

export type ActivePaneColumnSplitTarget = PaneColumnSplitTarget & {
  panelRect?: DOMRect
}

function escapeCssAttrValue(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(value)
  }
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

function getTabGroupBodyElement(groupId: string, worktreeId: string): HTMLElement | null {
  const escapedGroupId = escapeCssAttrValue(groupId)
  const escapedWorktreeId = escapeCssAttrValue(worktreeId)
  return document.querySelector<HTMLElement>(
    `[data-tab-group-body-id="${escapedGroupId}"][data-worktree-id="${escapedWorktreeId}"]`
  )
}

function measureTabGroupSplitRect(body: HTMLElement, panelRect: DOMRect): DOMRect {
  // Why: the side tab panel reorders tabs, so split edges must end where the body ends.
  if (!body.nextElementSibling?.matches('[data-tab-side-panel]')) {
    return panelRect
  }
  const width = body.getBoundingClientRect().right - panelRect.left
  return new DOMRect(panelRect.left, panelRect.top, width, panelRect.height)
}

export function getTabGroupPanelRect(groupId: string, worktreeId: string): DOMRect | null {
  return getTabGroupBodyElement(groupId, worktreeId)?.parentElement?.getBoundingClientRect() ?? null
}

function getTabGroupSplitRect(groupId: string, worktreeId: string): DOMRect | null {
  const body = getTabGroupBodyElement(groupId, worktreeId)
  const panelRect = body?.parentElement?.getBoundingClientRect()
  return body && panelRect ? measureTabGroupSplitRect(body, panelRect) : null
}

export function getTabGroupBodyRect(groupId: string, worktreeId: string): DOMRect | null {
  return getTabGroupBodyElement(groupId, worktreeId)?.getBoundingClientRect() ?? null
}

export function captureTabGroupPanelGeometrySnapshot(
  worktreeId: string
): TabGroupPanelGeometrySnapshot {
  const escapedWorktreeId = escapeCssAttrValue(worktreeId)
  const bodies = document.querySelectorAll<HTMLElement>(
    `[data-tab-group-body-id][data-worktree-id="${escapedWorktreeId}"]`
  )
  const entries: TabGroupPanelGeometryEntry[] = []
  for (const body of bodies) {
    const groupId = body.dataset.tabGroupBodyId
    const panelRect = body.parentElement?.getBoundingClientRect()
    if (!groupId || !panelRect) {
      continue
    }
    entries.push({
      groupId,
      panelRect,
      splitRect: measureTabGroupSplitRect(body, panelRect),
      bodyRect: body.getBoundingClientRect()
    })
  }

  return {
    entries,
    byGroupId: new Map(entries.map((entry) => [entry.groupId, entry]))
  }
}

// A pointer on a seam between groups, or just past one, drops on the nearest group.
const GUTTER_DROP_REACH_PX = 6

function distanceToPanel(pointer: { x: number; y: number }, rect: DOMRect): number {
  const dx = Math.max(rect.left - pointer.x, 0, pointer.x - rect.right)
  const dy = Math.max(rect.top - pointer.y, 0, pointer.y - rect.bottom)
  return Math.hypot(dx, dy)
}

/** The panel containing the pointer, else the nearest one within reach (a card gutter when framed, none otherwise). */
function nearestPanel(
  panels: readonly { groupId: string; panelRect: DOMRect }[],
  pointer: { x: number; y: number },
  reachPx: number
): { groupId: string; panelRect: DOMRect } | null {
  let nearest: { groupId: string; panelRect: DOMRect } | null = null
  let nearestDistance = reachPx
  for (const { groupId, panelRect } of panels) {
    const distance = distanceToPanel(pointer, panelRect)
    if (distance === 0) {
      return { groupId, panelRect }
    }
    if (distance <= nearestDistance) {
      nearest = { groupId, panelRect }
      nearestDistance = distance
    }
  }
  return nearest
}

function* domPanels(
  worktreeId: string,
  getPanelRect: (groupId: string, worktreeId: string) => DOMRect | null
): Generator<{ groupId: string; panelRect: DOMRect }> {
  const escapedWorktreeId = escapeCssAttrValue(worktreeId)
  const bodies = document.querySelectorAll<HTMLElement>(
    `[data-tab-group-body-id][data-worktree-id="${escapedWorktreeId}"]`
  )
  for (const body of bodies) {
    const groupId = body.dataset.tabGroupBodyId
    const panelRect = groupId ? getPanelRect(groupId, worktreeId) : null
    if (groupId && panelRect) {
      yield { groupId, panelRect }
    }
  }
}

export function findTabGroupPanelUnderPointer(
  worktreeId: string,
  pointer: { x: number; y: number },
  options: {
    geometry?: TabGroupPanelGeometrySnapshot | null
    getPanelRect?: (groupId: string, worktreeId: string) => DOMRect | null
  } = {}
): { groupId: string; panelRect: DOMRect } | null {
  const panels = options.geometry
    ? options.geometry.entries
    : [...domPanels(worktreeId, options.getPanelRect ?? getTabGroupPanelRect)]
  return nearestPanel(panels, pointer, panels.length > 1 ? GUTTER_DROP_REACH_PX : 0)
}

/** A gutter pointer acts at the nearest edge of the card it routes to. */
function clampToPanel(pointer: { x: number; y: number }, rect: DOMRect): { x: number; y: number } {
  return {
    x: Math.min(Math.max(pointer.x, rect.left), rect.right),
    y: Math.min(Math.max(pointer.y, rect.top), rect.bottom)
  }
}

export function resolvePanelEdgePaneColumnSplit({
  activeDrag,
  targetGroupId,
  worktreeId,
  pointer,
  groupsByWorktree,
  layoutByWorktree,
  panelRect: providedPanelRect,
  bodyRect: providedBodyRect
}: {
  activeDrag: TabDragItemData
  targetGroupId: string
  worktreeId: string
  pointer: { x: number; y: number }
  groupsByWorktree: Record<string, TabGroup[]>
  layoutByWorktree: Record<string, TabGroupLayoutNode>
  panelRect?: DOMRect | null
  bodyRect?: DOMRect | null
}): PaneColumnSplitTarget | null {
  // A tab this desktop created has no place of its own in the server's groups: no split.
  if (isDesktopCreatedTabInFrameDrawnServerWorkspace(worktreeId, activeDrag.unifiedTabId)) {
    return null
  }
  const panelRect = providedPanelRect ?? getTabGroupSplitRect(targetGroupId, worktreeId)
  if (!panelRect) {
    return null
  }
  // Require the pointer inside the panel because dnd-kit can retain a closest-center target after exit.
  if (
    pointer.x < panelRect.left ||
    pointer.x > panelRect.left + panelRect.width ||
    pointer.y < panelRect.top ||
    pointer.y > panelRect.top + panelRect.height
  ) {
    return null
  }

  const bodyRect = providedBodyRect ?? getTabGroupBodyRect(targetGroupId, worktreeId)

  const zone = resolvePaneColumnEdgeZone(panelRect, pointer, {
    bodyRect: bodyRect ?? null,
    tabStripHeightPx: TAB_GROUP_TAB_STRIP_HEIGHT_PX
  })
  if (!zone) {
    return null
  }

  const sourceGroup = (groupsByWorktree[worktreeId] ?? []).find(
    (group) => group.id === activeDrag.groupId
  )
  if (
    isPaneColumnSplitDropNoOp({
      sourceGroupId: activeDrag.groupId,
      targetGroupId,
      splitDirection: zone,
      sourceTabCount: serverTabCount(worktreeId, sourceGroup?.tabOrder ?? []),
      layout: layoutByWorktree[worktreeId]
    })
  ) {
    return null
  }

  if (activeDrag.groupId === targetGroupId) {
    if (
      !canDropTabIntoPaneBody({
        activeDrag,
        groupsByWorktree,
        overGroupId: targetGroupId,
        worktreeId
      })
    ) {
      return null
    }
  }

  return { groupId: targetGroupId, zone }
}

export function resolveActivePaneColumnSplitTarget({
  event,
  groupsByWorktree,
  layoutByWorktree,
  worktreeId,
  getDragPointer,
  geometry
}: {
  event: DragMoveEvent | DragOverEvent | DragEndEvent
  groupsByWorktree: Record<string, TabGroup[]>
  layoutByWorktree: Record<string, TabGroupLayoutNode>
  worktreeId: string
  getDragPointer: (event: DragMoveEvent | DragOverEvent | DragEndEvent) => {
    x: number
    y: number
  } | null
  geometry?: TabGroupPanelGeometrySnapshot | null
}): ActivePaneColumnSplitTarget | null {
  const activeData = event.active.data.current
  const rawPointer = getDragPointer(event)
  if (!isTabDragData(activeData) || !rawPointer) {
    return null
  }

  const overData = event.over?.data.current
  const panelHit = findTabGroupPanelUnderPointer(worktreeId, rawPointer, { geometry })
  const pointer = panelHit ? clampToPanel(rawPointer, panelHit.panelRect) : rawPointer

  if (isTabDragData(overData)) {
    // Reserve tab-strip hovers for insertion/reordering; create splits only on pane-body edges.
    if (!panelHit || pointer.y < panelHit.panelRect.top + TAB_GROUP_TAB_STRIP_HEIGHT_PX) {
      return null
    }
  }

  const targetGroupId =
    panelHit?.groupId ??
    (isTabDragData(overData) ? overData.groupId : null) ??
    (isPaneDropData(overData) ? overData.groupId : null)

  if (!targetGroupId) {
    return null
  }

  const targetGeometry = geometry?.byGroupId.get(targetGroupId)
  const panelRect = targetGeometry?.splitRect ?? getTabGroupSplitRect(targetGroupId, worktreeId)
  const splitTarget = resolvePanelEdgePaneColumnSplit({
    activeDrag: activeData,
    targetGroupId,
    worktreeId,
    pointer,
    groupsByWorktree,
    layoutByWorktree,
    panelRect,
    bodyRect: targetGeometry?.bodyRect
  })
  return splitTarget ? { ...splitTarget, panelRect: panelRect ?? undefined } : null
}
