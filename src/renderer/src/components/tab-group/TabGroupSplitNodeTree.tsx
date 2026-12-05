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
import { selectMaximizedGroupId } from '../../store/slices/tabs/tab-group-maximize'

import { ResizeHandle } from '../pane-resize/PaneSplitResizeHandle'

function layoutContainsGroup(node: TabGroupLayoutNode, groupId: string): boolean {
  return node.type === 'leaf'
    ? node.groupId === groupId
    : layoutContainsGroup(node.first, groupId) || layoutContainsGroup(node.second, groupId)
}

function SplitNode({
  node,
  nodePath,
  worktreeId,
  focusedGroupId,
  isWorktreeActive,
  hasSplitGroups,
  maximizedGroupId,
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
  maximizedGroupId?: string
  edgesByGroupId: ReadonlyMap<string, TabGroupEdgeTouch>
  tabStrip: TabGroupPanelTabStrip
  markdownAnnotationsEnabled: boolean
  isTabDragActive: boolean
  hoveredTabInsertion: HoveredTabInsertion | null
}): React.JSX.Element {
  const setTabGroupSplitRatio = useAppStore((state) => state.setTabGroupSplitRatio)
  const recordFeatureInteraction = useAppStore((state) => state.recordFeatureInteraction)

  if (node.type === 'leaf') {
    const isMaximized = node.groupId === maximizedGroupId
    // A zoomed group reads as a lone group: no card border, no split header reservations.
    const edges = isMaximized
      ? ALL_OUTER_EDGES
      : (edgesByGroupId.get(node.groupId) ?? ALL_OUTER_EDGES)
    return (
      <TabGroupPanel
        groupId={node.groupId}
        worktreeId={worktreeId}
        isVisible={isWorktreeActive}
        // Retain hidden PTYs/layouts, but grant global terminal shortcuts only to the visible focused group.
        isFocused={isWorktreeActive && node.groupId === focusedGroupId}
        hasSplitGroups={hasSplitGroups && !isMaximized}
        tabStrip={tabStrip}
        markdownAnnotationsEnabled={markdownAnnotationsEnabled}
        // A teammate's workspace keeps that space in its viewing row above the strips.
        reserveClosedExplorerToggleSpace={
          edges.top && edges.right && !isPersonWorkspaceKey(worktreeId)
        }
        reserveCollapsedSidebarHeaderSpace={
          edges.top && edges.left && !isPersonWorkspaceKey(worktreeId)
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
  const firstHoldsMaximized =
    maximizedGroupId !== undefined && layoutContainsGroup(node.first, maximizedGroupId)
  const secondHoldsMaximized =
    maximizedGroupId !== undefined && layoutContainsGroup(node.second, maximizedGroupId)
  const zoomingHere = firstHoldsMaximized || secondHoldsMaximized

  return (
    <div
      className="flex flex-1 min-w-0 min-h-0 overflow-hidden"
      style={{ flexDirection: isHorizontal ? 'row' : 'column' }}
    >
      <div
        className="flex min-w-0 min-h-0 overflow-hidden"
        style={{
          flex: firstHoldsMaximized ? '1 1 auto' : `${ratio} 1 0%`,
          display: secondHoldsMaximized ? 'none' : undefined
        }}
      >
        <SplitNode
          node={node.first}
          nodePath={nodePath.length > 0 ? `${nodePath}.first` : 'first'}
          worktreeId={worktreeId}
          focusedGroupId={focusedGroupId}
          isWorktreeActive={isWorktreeActive}
          hasSplitGroups={hasSplitGroups}
          maximizedGroupId={maximizedGroupId}
          edgesByGroupId={edgesByGroupId}
          tabStrip={tabStrip}
          markdownAnnotationsEnabled={markdownAnnotationsEnabled}
          isTabDragActive={isTabDragActive}
          hoveredTabInsertion={hoveredTabInsertion}
        />
      </div>
      {/* Why: a zoomed group has no seam to drag. */}
      {zoomingHere ? null : (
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
      )}
      <div
        className="flex min-w-0 min-h-0 overflow-hidden"
        style={{
          flex: secondHoldsMaximized ? '1 1 auto' : `${1 - ratio} 1 0%`,
          display: firstHoldsMaximized ? 'none' : undefined
        }}
      >
        <SplitNode
          node={node.second}
          nodePath={nodePath.length > 0 ? `${nodePath}.second` : 'second'}
          worktreeId={worktreeId}
          focusedGroupId={focusedGroupId}
          isWorktreeActive={isWorktreeActive}
          hasSplitGroups={hasSplitGroups}
          maximizedGroupId={maximizedGroupId}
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
  const maximizedGroupId = useAppStore((state) => selectMaximizedGroupId(state, worktreeId))
  return (
    <SplitNode
      node={layout}
      nodePath=""
      worktreeId={worktreeId}
      focusedGroupId={focusedGroupId}
      isWorktreeActive={isWorktreeActive}
      hasSplitGroups={hasSplitGroups}
      maximizedGroupId={maximizedGroupId}
      edgesByGroupId={edgesByGroupId}
      tabStrip={tabStrip}
      markdownAnnotationsEnabled={markdownAnnotationsEnabled}
      isTabDragActive={isTabDragActive}
      hoveredTabInsertion={hoveredTabInsertion}
    />
  )
}
