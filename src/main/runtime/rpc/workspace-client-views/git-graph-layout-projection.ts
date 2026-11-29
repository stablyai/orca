import { GIT_GRAPH_TAB_CAPABILITY } from '../../../../shared/source-control/runtime/git-graph-capabilities'
import { visibleGroupTree } from '../../../../shared/workspace-layout/client-views/workspace-layout-client-visibility'
import type { PublishedWorkspaceLayout } from '../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import { createLayoutFrameProjection, type LayoutFrameProjection } from './layout-frame-projection'
export function readsGitGraph(capabilities?: readonly string[]): boolean {
  return capabilities?.includes(GIT_GRAPH_TAB_CAPABILITY) === true
}

export function projectGitGraphLayout(layout: PublishedWorkspaceLayout): PublishedWorkspaceLayout {
  const hidden = new Set(layout.tabs.filter((tab) => tab.kind === 'git-graph').map((tab) => tab.id))
  if (!hidden.size) {
    return layout
  }
  const hiddenFiles = new Set(
    layout.tabs.filter((tab) => hidden.has(tab.id)).map((tab) => tab.entityId)
  )
  const groups = layout.groups
    .filter((group) => !group.tabIds.length || group.tabIds.some((id) => !hidden.has(id)))
    .map((group) => ({ ...group, tabIds: group.tabIds.filter((id) => !hidden.has(id)) }))
  return {
    ...layout,
    tabs: layout.tabs.filter((tab) => !hidden.has(tab.id)),
    editorFiles: layout.editorFiles.filter((file) => !hiddenFiles.has(file.filePath)),
    groups,
    groupLayout: visibleGroupTree(layout.groupLayout, new Set(groups.map((group) => group.id)))
  }
}

export function createGitGraphFrameProjection(): LayoutFrameProjection {
  return createLayoutFrameProjection(projectGitGraphLayout, (records) =>
    records.tabs.some((tab) => tab.kind === 'git-graph')
  )
}
