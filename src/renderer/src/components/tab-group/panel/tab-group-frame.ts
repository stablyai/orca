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

/** Pane-card frame attributes for a group host. Groups sit flush against 1px split lines and overhang
 * outer edges by 1px so no double borders or rounded corner notches appear at split seams. */
export function tabGroupPaneFrameAttributes(_hasSplitGroups: boolean): TabGroupPaneFrameAttributes {
  return FLUSH_GROUP_FRAME
}

export type TabGroupPaneFrameAttributes = {
  'data-hide-single-pane-border': '' | undefined
  'data-quiet-single-pane-border': '' | undefined
  'data-flush-edges': '' | undefined
}

const FLUSH_GROUP_FRAME: TabGroupPaneFrameAttributes = {
  'data-hide-single-pane-border': '',
  'data-quiet-single-pane-border': undefined,
  'data-flush-edges': ''
}

/** A pane toolbar (browser address row, emulator bar) takes the pane color so it reads as part of the pane. */
export const STRIP_TINTED_TOOLBAR_CLASS = 'border-b border-strip-border bg-(--pane-header)'
