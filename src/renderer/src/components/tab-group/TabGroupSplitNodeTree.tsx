import { useRef } from 'react'
import type { TabGroupLayoutNode } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import TabGroupPanel from './TabGroupPanel'
import { useTabGroupMaximizeSettle } from './panel/use-tab-group-maximize-settle'
import {
  ALL_OUTER_EDGES,
  resolveTabGroupEdgesById,
  type TabGroupEdgeTouch
} from './panel/tab-group-frame'
import type { HoveredTabInsertion } from './drag/tab-insertion'
import { setGroupRatioThroughLayoutOwner } from '../../runtime/workspace-layout/commands/tab-group-layout-owner-commands'
import { isPersonWorkspaceKey } from '../../../../shared/workspace/identity/person-workspace-key'
import { ResizeHandle } from '../pane-resize/PaneSplitResizeHandle'
import { MIN_SPLIT_RATIO } from '../pane-resize/pane-split-drag-ratio'
import { appStoreActions } from '@/store/actions'
import { useMaximizedGroupId } from '../../store/slices/tabs/use-maximized-group-id'

// A tab floor, both scroll buttons, + and pane actions.
const STRIP_FLOOR_WIDTH = 160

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
  reservedTopRightWidth,
  touchesTopRight,
  markdownAnnotationsEnabled,
  isTabDragActive,
  hoveredTabInsertion,
  rootRef
}: {
  node: TabGroupLayoutNode
  nodePath: string
  worktreeId: string
  focusedGroupId?: string
  isWorktreeActive: boolean
  hasSplitGroups: boolean
  maximizedGroupId?: string
  edgesByGroupId: ReadonlyMap<string, TabGroupEdgeTouch>
  reservedTopRightWidth: number | undefined
  touchesTopRight: boolean
  markdownAnnotationsEnabled: boolean
  isTabDragActive: boolean
  hoveredTabInsertion: HoveredTabInsertion | null
  rootRef?: React.RefObject<HTMLDivElement | null>
}): React.JSX.Element {
  const recordFeatureInteraction = appStoreActions.recordFeatureInteraction

  if (node.type === 'leaf') {
    const isMaximized = node.groupId === maximizedGroupId
    // A zoomed group reads as a lone group visually, while keeping structural split actions available.
    const edges = isMaximized
      ? ALL_OUTER_EDGES
      : (edgesByGroupId.get(node.groupId) ?? ALL_OUTER_EDGES)
    // A host drawing its own window chrome sits away from the app's sidebars; a teammate's workspace reserves in its viewing row.
    const reserveAppChrome =
      reservedTopRightWidth === undefined && !isPersonWorkspaceKey(worktreeId)
    return (
      <TabGroupPanel
        groupId={node.groupId}
        worktreeId={worktreeId}
        isVisible={isWorktreeActive}
        // Retain hidden PTYs/layouts, but grant global terminal shortcuts only to the visible focused group.
        isFocused={isWorktreeActive && node.groupId === focusedGroupId}
        hasSplitGroups={hasSplitGroups}
        isMaximizedGroup={isMaximized}
        isTopEdge={edges.top}
        isShellTopStrip={edges.top && reserveAppChrome}
        outerEdges={edges}
        markdownAnnotationsEnabled={markdownAnnotationsEnabled}
        reservedRightWidth={edges.top && edges.right ? reservedTopRightWidth : undefined}
        reserveClosedExplorerToggleSpace={edges.top && edges.right && reserveAppChrome}
        reserveCollapsedSidebarHeaderSpace={edges.top && edges.left && reserveAppChrome}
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
  // The top-right strip keeps room for its tabs and actions beside the host's chrome; nested splits keep their sibling.
  const secondPaneMinWidth =
    !zoomingHere && isHorizontal && touchesTopRight && reservedTopRightWidth !== undefined
      ? reservedTopRightWidth + STRIP_FLOOR_WIDTH
      : undefined

  return (
    <div
      ref={rootRef}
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
          reservedTopRightWidth={reservedTopRightWidth}
          touchesTopRight={touchesTopRight && !isHorizontal}
          markdownAnnotationsEnabled={markdownAnnotationsEnabled}
          isTabDragActive={isTabDragActive}
          hoveredTabInsertion={hoveredTabInsertion}
        />
      </div>
      {/* Why: a zoomed group has no seam to drag. */}
      {zoomingHere ? null : (
        <ResizeHandle
          direction={node.direction}
          ratio={ratio}
          // Groups resize from a 1px seam whose grab area reaches past the line.
          gutter
          // Hidden strips unmount; re-arm tab-row measurement when the workspace reveals.
          avoidTabRows={isHorizontal && isWorktreeActive}
          secondPaneMinWidth={secondPaneMinWidth}
          layoutKey={node.second}
          onResizeStart={() => recordFeatureInteraction('terminal-panes')}
          onRatioChange={(nextRatio) =>
            setGroupRatioThroughLayoutOwner(worktreeId, nodePath, nextRatio)
          }
        />
      )}
      <div
        className="flex min-w-0 min-h-0 overflow-hidden"
        style={{
          flex: secondHoldsMaximized ? '1 1 auto' : `${1 - ratio} 1 0%`,
          display: firstHoldsMaximized ? 'none' : undefined,
          minWidth:
            secondPaneMinWidth === undefined
              ? undefined
              : `min(${secondPaneMinWidth}px, ${(1 - MIN_SPLIT_RATIO) * 100}%)`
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
          reservedTopRightWidth={reservedTopRightWidth}
          touchesTopRight={touchesTopRight && isHorizontal}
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
  reservedTopRightWidth,
  markdownAnnotationsEnabled = true
}: {
  layout: TabGroupLayoutNode
  worktreeId: string
  focusedGroupId?: string
  isWorktreeActive: boolean
  isTabDragActive: boolean
  hoveredTabInsertion: HoveredTabInsertion | null
  /** Px width of chrome the host draws over the top-right strip, in place of the app's sidebar and window controls. */
  reservedTopRightWidth?: number
  /** Off for scratch workspaces (the floating panel) whose markdown is not a review surface. */
  markdownAnnotationsEnabled?: boolean
}): React.JSX.Element {
  const hasSplitGroups = layout.type === 'split'
  const edgesByGroupId = resolveTabGroupEdgesById(layout)
  const maximizedGroupId = useMaximizedGroupId(worktreeId)
  const rootSplitRef = useRef<HTMLDivElement | null>(null)
  useTabGroupMaximizeSettle(rootSplitRef, maximizedGroupId, isWorktreeActive)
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
      reservedTopRightWidth={reservedTopRightWidth}
      touchesTopRight
      markdownAnnotationsEnabled={markdownAnnotationsEnabled}
      isTabDragActive={isTabDragActive}
      hoveredTabInsertion={hoveredTabInsertion}
      rootRef={rootSplitRef}
    />
  )
}
