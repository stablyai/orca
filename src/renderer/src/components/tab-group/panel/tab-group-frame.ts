import { isFloatingWorkspaceId } from '../../../../../shared/workspace/identity/floating-workspace-worktree'
import type { TabGroupLayoutNode } from '../../../../../shared/workspace-layout/tab-groups/tab-types'

export type TabGroupEdgeTouch = {
  top: boolean
  right: boolean
  bottom: boolean
  left: boolean
}

export type TabGroupSeamCorners = {
  topLeft: boolean
  topRight: boolean
  bottomRight: boolean
  bottomLeft: boolean
}

export const ALL_OUTER_EDGES: TabGroupEdgeTouch = {
  top: true,
  right: true,
  bottom: true,
  left: true
}

const EMPTY_EDGES_BY_ID: ReadonlyMap<string, TabGroupEdgeTouch> = new Map()
const edgesByLayoutCache = new WeakMap<TabGroupLayoutNode, ReadonlyMap<string, TabGroupEdgeTouch>>()

/** Main-window splits separate group tiles with a 6px inner seam; floating panels keep a 1px divider. */
export function hasTabGroupSplitSeam(worktreeId: string, hasSplitGroups: boolean): boolean {
  return hasSplitGroups && !isFloatingWorkspaceId(worktreeId)
}

/** Derive which outer workspace edges each leaf group touches once per layout tree (shared across tree and overlays). */
export function resolveTabGroupEdgesById(
  layout: TabGroupLayoutNode | undefined
): ReadonlyMap<string, TabGroupEdgeTouch> {
  if (!layout) {
    return EMPTY_EDGES_BY_ID
  }
  const cached = edgesByLayoutCache.get(layout)
  if (cached) {
    return cached
  }
  const result = new Map<string, TabGroupEdgeTouch>()
  const visit = (node: TabGroupLayoutNode, edges: TabGroupEdgeTouch): void => {
    if (node.type === 'leaf') {
      result.set(node.groupId, edges)
      return
    }
    if (node.direction === 'horizontal') {
      visit(node.first, { ...edges, right: false })
      visit(node.second, { ...edges, left: false })
      return
    }
    visit(node.first, { ...edges, bottom: false })
    visit(node.second, { ...edges, top: false })
  }
  visit(layout, ALL_OUTER_EDGES)
  edgesByLayoutCache.set(layout, result)
  return result
}

export function resolveTabGroupEdgeTouch(
  layout: TabGroupLayoutNode | undefined,
  groupId: string | undefined
): TabGroupEdgeTouch | null {
  if (!layout || !groupId) {
    return null
  }
  return resolveTabGroupEdgesById(layout).get(groupId) ?? null
}

/** Round every corner that borders an inner split seam; keep outer corners flush and square. */
export function seamCornersFromEdges(edges: TabGroupEdgeTouch): TabGroupSeamCorners {
  return {
    topLeft: !edges.top || !edges.left,
    topRight: !edges.top || !edges.right,
    bottomRight: !edges.bottom || !edges.right,
    bottomLeft: !edges.bottom || !edges.left
  }
}

export function tabGroupSeamCornerClasses(corners: TabGroupSeamCorners): string {
  const classes: string[] = []
  if (corners.topLeft) {
    classes.push('rounded-tl-lg')
  }
  if (corners.topRight) {
    classes.push('rounded-tr-lg')
  }
  if (corners.bottomRight) {
    classes.push('rounded-br-lg')
  }
  if (corners.bottomLeft) {
    classes.push('rounded-bl-lg')
  }
  return classes.join(' ')
}

/** Overlay hosts anchor to the group body (below the strip), so they clip only bottom seam corners. */
export function tabGroupOverlaySeamCornerClasses(corners: TabGroupSeamCorners): string {
  if (corners.bottomLeft && corners.bottomRight) {
    return 'rounded-b-lg'
  }
  if (corners.bottomLeft) {
    return 'rounded-bl-lg'
  }
  if (corners.bottomRight) {
    return 'rounded-br-lg'
  }
  return ''
}

/** A pane toolbar right under the tab strip takes the strip's tint (and its unfocused-group shade) so the two read as one header. */
export const STRIP_TINTED_TOOLBAR_CLASS =
  'border-b border-strip-border bg-tab-bar [[data-unfocused-split-group]_&]:bg-strip-bg-unfocused-group'

/** A filled field on that toolbar steps down with it, so it never matches the unfocused tint. */
export const STRIP_TOOLBAR_FIELD_CLASS =
  'bg-muted [[data-unfocused-split-group]_&]:bg-toolbar-field-unfocused-group'
