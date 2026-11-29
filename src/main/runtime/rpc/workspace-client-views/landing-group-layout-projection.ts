// An empty landing group shows only to the client view that made it, until its first tab lands; every
// client's frames leave out main's own `landingFor` marks.

import {
  showsLandingGroup,
  visibleGroupTree
} from '../../../../shared/workspace-layout/client-views/workspace-layout-client-visibility'
import type { PublishedWorkspaceLayout } from '../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import { createLayoutFrameProjection, type LayoutFrameProjection } from './layout-frame-projection'

export function projectLandingGroups(
  layout: PublishedWorkspaceLayout,
  viewer: string | undefined
): PublishedWorkspaceLayout {
  if (!layout.groups.some((group) => group.landingFor)) {
    return layout
  }
  const groups = layout.groups.flatMap(({ landingFor, ...group }) =>
    showsLandingGroup({ landingFor }, viewer) ? [group] : []
  )
  const { groupLayout, ...rest } = layout
  const tree =
    groups.length < layout.groups.length
      ? visibleGroupTree(groupLayout, new Set(groups.map((group) => group.id)))
      : groupLayout
  return { ...rest, groups, ...(tree ? { groupLayout: tree } : {}) }
}

export function createLandingGroupFrameProjection(
  viewer: string | undefined
): LayoutFrameProjection {
  return createLayoutFrameProjection(
    (layout) => projectLandingGroups(layout, viewer),
    (records) => records.workspace.groups.some((group) => group.landingFor)
  )
}
