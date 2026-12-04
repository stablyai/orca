import { isFloatingWorkspaceId } from '../../../../../shared/workspace/identity/floating-workspace-worktree'
import type { TabGroupLayoutNode } from '../../../../../shared/workspace-layout/tab-groups/tab-types'

export type TabGroupEdgeTouch = {
  top: boolean
  right: boolean
  bottom: boolean
  left: boolean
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

/** Pane-card frame attributes for an overlay host: one group hides the lone card's border, and sides on the
 * workspace's right, bottom or left edge sit flush (the card overhangs its clip by its border). */
export function tabGroupPaneFrameAttributes(
  edges: TabGroupEdgeTouch | null,
  hasSplitGroups: boolean
): TabGroupPaneFrameAttributes {
  const touch = edges ?? ALL_OUTER_EDGES
  return {
    'data-hide-single-pane-border': hasSplitGroups ? undefined : '',
    'data-flush-right': touch.right ? '' : undefined,
    'data-flush-bottom': touch.bottom ? '' : undefined,
    'data-flush-left': touch.left ? '' : undefined
  }
}

export type TabGroupPaneFrameAttributes = {
  'data-hide-single-pane-border': '' | undefined
  'data-flush-right': '' | undefined
  'data-flush-bottom': '' | undefined
  'data-flush-left': '' | undefined
}

/** A pane toolbar right under the tab strip takes the strip's colour so the two read as one header. */
export const STRIP_TINTED_TOOLBAR_CLASS = 'border-b border-strip-border bg-app-canvas'
