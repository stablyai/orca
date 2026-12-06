import type { TabGroupLayoutNode } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { useAppStore } from '../../store/index'
import TabGroupPanel, { type TabGroupPanelTabStrip } from './TabGroupPanel'
import { ALL_OUTER_EDGES, resolveTabGroupEdgesById } from './panel/tab-group-frame'
import type { HoveredTabInsertion } from './drag/tab-insertion'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { setGroupRatioThroughLayoutOwner } from '../../runtime/workspace-layout/commands/tab-group-layout-owner-commands'
import '../browser-pane/host-guest/drag/webview-drag-passthrough'
import { isPersonWorkspaceKey } from '../../../../shared/workspace/identity/person-workspace-key'

import { PaneSplitTree } from '../pane-resize/PaneSplitTree'

/** Host this chrome-free tree in a sized flex container or panes collapse; the host owns drag scope and outer seams. */
export function TabGroupSplitNodeTree({
  layout,
  worktreeId,
  focusedGroupId,
  isWorktreeActive,
  isTabDragActive,
  hoveredTabInsertion,
  tabStrip = 'attached',
  markdownAnnotationsEnabled = true
}: {
  layout: TabGroupLayoutNode
  worktreeId: string
  focusedGroupId?: string
  isWorktreeActive: boolean
  isTabDragActive: boolean
  hoveredTabInsertion: HoveredTabInsertion | null
  tabStrip?: TabGroupPanelTabStrip
  /** Off for scratch workspaces (the floating panel) whose markdown is not a review surface. */
  markdownAnnotationsEnabled?: boolean
}): React.JSX.Element {
  const setTabGroupSplitRatio = useAppStore((state) => state.setTabGroupSplitRatio)
  const recordFeatureInteraction = useAppStore((state) => state.recordFeatureInteraction)
  const hasSplitGroups = layout.type === 'split'
  const edgesByGroupId = resolveTabGroupEdgesById(layout)
  return (
    <PaneSplitTree
      layout={layout}
      gutter
      avoidTabRows={tabStrip === 'attached' && isWorktreeActive}
      onResizeStart={() => recordFeatureInteraction('terminal-panes')}
      onRatioChange={(path, ratio) =>
        ORCA_LAYOUT_OWNER_IS_MAIN
          ? setGroupRatioThroughLayoutOwner(worktreeId, path.join('.'), ratio)
          : setTabGroupSplitRatio(worktreeId, path.join('.'), ratio)
      }
      renderLeaf={(groupId) => {
        const edges = edgesByGroupId.get(groupId) ?? ALL_OUTER_EDGES
        return (
          <TabGroupPanel
            groupId={groupId}
            worktreeId={worktreeId}
            isVisible={isWorktreeActive}
            isFocused={isWorktreeActive && groupId === focusedGroupId}
            hasSplitGroups={hasSplitGroups}
            isTopEdge={edges.top}
            tabStrip={tabStrip}
            markdownAnnotationsEnabled={markdownAnnotationsEnabled}
            reserveClosedExplorerToggleSpace={
              edges.top && edges.right && !isPersonWorkspaceKey(worktreeId)
            }
            reserveCollapsedSidebarHeaderSpace={
              edges.top && edges.left && !isPersonWorkspaceKey(worktreeId)
            }
            isTabDragActive={isTabDragActive}
            hoveredTabInsertion={
              hoveredTabInsertion?.groupId === groupId ? hoveredTabInsertion : null
            }
          />
        )
      }}
    />
  )
}
