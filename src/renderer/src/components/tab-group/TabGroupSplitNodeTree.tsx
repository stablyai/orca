import type { TabGroupLayoutNode } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { useAppStore } from '../../store/index'
import TabGroupPanel, { type TabGroupPanelTabStrip } from './TabGroupPanel'
import {
  ALL_OUTER_EDGES,
  resolveTabGroupEdgesById,
  type TabGroupEdgeTouch
} from './panel/tab-group-frame'
import type { HoveredTabInsertion } from './drag/tab-insertion'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { setGroupRatioThroughLayoutOwner } from '../../runtime/workspace-layout/commands/tab-group-layout-owner-commands'
import '../browser-pane/host-guest/drag/webview-drag-passthrough'
import { isPersonWorkspaceKey } from '../../../../shared/workspace/identity/person-workspace-key'

import {
  isBotWindow,
  isSingleWorkspaceWindow,
  isTabWindow
} from '@/lib/workspace/ownership/window-ownership-client'
import {
  TabWindowStripLeading,
  TabWindowStripTrailing
} from '@/app-shell/chrome/TabWindowStripChrome'
import { ResizeHandle } from '../pane-resize/PaneSplitResizeHandle'

function SplitNode({
  node,
  nodePath,
  worktreeId,
  focusedGroupId,
  isWorktreeActive,
  hasSplitGroups,
  edgesByGroupId,
  tabStrip,
  markdownAnnotationsEnabled,
  isTabDragActive,
  hoveredTabInsertion
}: {
  node: TabGroupLayoutNode
  nodePath: string
  worktreeId: string
  focusedGroupId?: string
  isWorktreeActive: boolean
  hasSplitGroups: boolean
  edgesByGroupId: ReadonlyMap<string, TabGroupEdgeTouch>
  tabStrip: TabGroupPanelTabStrip
  markdownAnnotationsEnabled: boolean
  isTabDragActive: boolean
  hoveredTabInsertion: HoveredTabInsertion | null
}): React.JSX.Element {
  const setTabGroupSplitRatio = useAppStore((state) => state.setTabGroupSplitRatio)
  const recordFeatureInteraction = useAppStore((state) => state.recordFeatureInteraction)
  const botSlimHeader = useAppStore((state) => isBotWindow() && !state.sidebarOpen)

  if (node.type === 'leaf') {
    const tabWindow = isTabWindow()
    const hasTopWorkspaceHeader = (isSingleWorkspaceWindow() && !tabWindow) || botSlimHeader
    const edges = edgesByGroupId.get(node.groupId) ?? ALL_OUTER_EDGES
    return (
      <TabGroupPanel
        groupId={node.groupId}
        worktreeId={worktreeId}
        isVisible={isWorktreeActive}
        // Retain hidden PTYs/layouts, but grant global terminal shortcuts only to the visible focused group.
        isFocused={isWorktreeActive && node.groupId === focusedGroupId}
        hasSplitGroups={hasSplitGroups}
        tabStrip={tabStrip}
        markdownAnnotationsEnabled={markdownAnnotationsEnabled}
        // A teammate's workspace keeps that space in its viewing row above the strips.
        reserveClosedExplorerToggleSpace={
          !hasTopWorkspaceHeader &&
          !tabWindow &&
          edges.top &&
          edges.right &&
          !isPersonWorkspaceKey(worktreeId)
        }
        reserveCollapsedSidebarHeaderSpace={
          !hasTopWorkspaceHeader &&
          !tabWindow &&
          edges.top &&
          edges.left &&
          !isPersonWorkspaceKey(worktreeId)
        }
        stripLeading={tabWindow && edges.top && edges.left ? <TabWindowStripLeading /> : undefined}
        stripTrailing={
          tabWindow && edges.top && edges.right ? <TabWindowStripTrailing /> : undefined
        }
        isTabDragActive={isTabDragActive}
        hoveredTabInsertion={
          hoveredTabInsertion?.groupId === node.groupId ? hoveredTabInsertion : null
        }
      />
    )
  }

  const isHorizontal = node.direction === 'horizontal'
  const ratio = node.ratio ?? 0.5

  return (
    <div
      className="flex flex-1 min-w-0 min-h-0 overflow-hidden"
      style={{ flexDirection: isHorizontal ? 'row' : 'column' }}
    >
      <div className="flex min-w-0 min-h-0 overflow-hidden" style={{ flex: `${ratio} 1 0%` }}>
        <SplitNode
          node={node.first}
          nodePath={nodePath.length > 0 ? `${nodePath}.first` : 'first'}
          worktreeId={worktreeId}
          focusedGroupId={focusedGroupId}
          isWorktreeActive={isWorktreeActive}
          hasSplitGroups={hasSplitGroups}
          edgesByGroupId={edgesByGroupId}
          tabStrip={tabStrip}
          markdownAnnotationsEnabled={markdownAnnotationsEnabled}
          isTabDragActive={isTabDragActive}
          hoveredTabInsertion={hoveredTabInsertion}
        />
      </div>
      <ResizeHandle
        direction={node.direction}
        // Groups resize from the whole 6px seam between their cards.
        gutter
        onResizeStart={() => recordFeatureInteraction('terminal-panes')}
        onRatioChange={(nextRatio) =>
          ORCA_LAYOUT_OWNER_IS_MAIN
            ? setGroupRatioThroughLayoutOwner(worktreeId, nodePath, nextRatio)
            : setTabGroupSplitRatio(worktreeId, nodePath, nextRatio)
        }
      />
      <div className="flex min-w-0 min-h-0 overflow-hidden" style={{ flex: `${1 - ratio} 1 0%` }}>
        <SplitNode
          node={node.second}
          nodePath={nodePath.length > 0 ? `${nodePath}.second` : 'second'}
          worktreeId={worktreeId}
          focusedGroupId={focusedGroupId}
          isWorktreeActive={isWorktreeActive}
          hasSplitGroups={hasSplitGroups}
          edgesByGroupId={edgesByGroupId}
          tabStrip={tabStrip}
          markdownAnnotationsEnabled={markdownAnnotationsEnabled}
          isTabDragActive={isTabDragActive}
          hoveredTabInsertion={hoveredTabInsertion}
        />
      </div>
    </div>
  )
}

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
  const hasSplitGroups = layout.type === 'split'
  const edgesByGroupId = resolveTabGroupEdgesById(layout)
  return (
    <SplitNode
      node={layout}
      nodePath=""
      worktreeId={worktreeId}
      focusedGroupId={focusedGroupId}
      isWorktreeActive={isWorktreeActive}
      hasSplitGroups={hasSplitGroups}
      edgesByGroupId={edgesByGroupId}
      tabStrip={tabStrip}
      markdownAnnotationsEnabled={markdownAnnotationsEnabled}
      isTabDragActive={isTabDragActive}
      hoveredTabInsertion={hoveredTabInsertion}
    />
  )
}
