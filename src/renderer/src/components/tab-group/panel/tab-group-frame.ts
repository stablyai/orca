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

/** Derive which outer workspace edges each leaf group touches once per layout tree (for the strip's header-space reservations). */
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

/** Pane-card frame attributes for a group host. A lone group hides its card border and lets the card overhang
 * its clip on the workspace edges; split groups never overhang, so the focus outline shows on every side. */
export function tabGroupPaneFrameAttributes(hasSplitGroups: boolean): TabGroupPaneFrameAttributes {
  return hasSplitGroups ? SPLIT_GROUP_FRAME : SINGLE_GROUP_FRAME
}

export type TabGroupPaneFrameAttributes = {
  'data-hide-single-pane-border': '' | undefined
  'data-flush-edges': '' | undefined
}

const SINGLE_GROUP_FRAME: TabGroupPaneFrameAttributes = {
  'data-hide-single-pane-border': '',
  'data-flush-edges': ''
}

const SPLIT_GROUP_FRAME: TabGroupPaneFrameAttributes = {
  'data-hide-single-pane-border': undefined,
  'data-flush-edges': undefined
}

/** A pane toolbar right under the tab strip takes the strip's colour so the two read as one header. */
export const STRIP_TINTED_TOOLBAR_CLASS = 'border-b border-strip-border bg-app-canvas'
