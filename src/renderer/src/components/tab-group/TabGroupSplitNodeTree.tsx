import { useRef, type RefObject } from 'react'
import { TabGroupMotion } from './TabGroupMotion'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { TabGroupLayoutNode } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { useExpandedTabGroup } from './expanded-tab-group'
import TabGroupPanel from './TabGroupPanel'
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

// A tab floor, both scroll buttons, + and pane actions.
const STRIP_FLOOR_WIDTH = 160

function SplitNode({
  rootRef,
  node,
  nodePath,
  expandedGroupId,
  worktreeId,
  focusedGroupId,
  isWorktreeActive,
  hasSplitGroups,
  edgesByGroupId,
  reservedTopRightWidth,
  touchesTopRight,
  markdownAnnotationsEnabled,
  isTabDragActive,
  hoveredTabInsertion
}: {
  rootRef?: RefObject<HTMLDivElement | null>
  node: TabGroupLayoutNode
  expandedGroupId?: string
  nodePath: string
  worktreeId: string
  focusedGroupId?: string
  isWorktreeActive: boolean
  hasSplitGroups: boolean
  edgesByGroupId: ReadonlyMap<string, TabGroupEdgeTouch>
  reservedTopRightWidth: number | undefined
  touchesTopRight: boolean
  markdownAnnotationsEnabled: boolean
  isTabDragActive: boolean
  hoveredTabInsertion: HoveredTabInsertion | null
}): React.JSX.Element {
  const recordFeatureInteraction = appStoreActions.recordFeatureInteraction

  if (node.type === 'leaf') {
    const edges =
      expandedGroupId === node.groupId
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

  const showFirst = !expandedGroupId || resolveTabGroupEdgesById(node.first).has(expandedGroupId)
  const showSecond = !expandedGroupId || resolveTabGroupEdgesById(node.second).has(expandedGroupId)
  const isHorizontal = node.direction === 'horizontal'
  const ratio = node.ratio ?? 0.5
  // The top-right strip keeps room for its tabs and actions beside the host's chrome; nested splits keep their sibling.
  const secondPaneMinWidth =
    isHorizontal && touchesTopRight && reservedTopRightWidth !== undefined
      ? reservedTopRightWidth + STRIP_FLOOR_WIDTH
      : undefined

  return (
    <div
      ref={rootRef}
      data-group-split=""
      className="flex flex-1 min-w-0 min-h-0 overflow-hidden"
      style={{ flexDirection: isHorizontal ? 'row' : 'column' }}
    >
      <div
        className="flex min-w-0 min-h-0 overflow-hidden"
        style={{
          display: showFirst ? undefined : 'none',
          flex: expandedGroupId ? 1 : `${ratio} 1 0%`
        }}
      >
        <SplitNode
          expandedGroupId={expandedGroupId}
          node={node.first}
          nodePath={nodePath.length > 0 ? `${nodePath}.first` : 'first'}
          worktreeId={worktreeId}
          focusedGroupId={focusedGroupId}
          isWorktreeActive={isWorktreeActive}
          hasSplitGroups={hasSplitGroups}
          edgesByGroupId={edgesByGroupId}
          reservedTopRightWidth={reservedTopRightWidth}
          touchesTopRight={touchesTopRight && !isHorizontal}
          markdownAnnotationsEnabled={markdownAnnotationsEnabled}
          isTabDragActive={isTabDragActive}
          hoveredTabInsertion={hoveredTabInsertion}
        />
      </div>
      {!expandedGroupId && (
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
            setGroupRatioThroughLayoutOwner(worktreeId, node, nodePath, nextRatio)
          }
        />
      )}
      <div
        className="flex min-w-0 min-h-0 overflow-hidden"
        style={{
          display: showSecond ? undefined : 'none',
          flex: expandedGroupId ? 1 : `${1 - ratio} 1 0%`,
          minWidth:
            secondPaneMinWidth === undefined
              ? undefined
              : `min(${secondPaneMinWidth}px, ${(1 - MIN_SPLIT_RATIO) * 100}%)`
        }}
      >
        <SplitNode
          expandedGroupId={expandedGroupId}
          node={node.second}
          nodePath={nodePath.length > 0 ? `${nodePath}.second` : 'second'}
          worktreeId={worktreeId}
          focusedGroupId={focusedGroupId}
          isWorktreeActive={isWorktreeActive}
          hasSplitGroups={hasSplitGroups}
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
  const rootRef = useRef<HTMLDivElement>(null)
  const animate = useAppStoreKey('settings', (settings) => settings?.terminalAnimateSplits === true)
  const expandedGroupId = useExpandedTabGroup(worktreeId)
  const hasSplitGroups = !expandedGroupId && layout.type === 'split'
  const edgesByGroupId = resolveTabGroupEdgesById(layout)
  return (
    <TabGroupMotion
      rootRef={rootRef}
      enabled={isWorktreeActive && animate}
      groups={edgesByGroupId}
      expanded={expandedGroupId}
    >
      <SplitNode
        rootRef={rootRef}
        expandedGroupId={expandedGroupId}
        node={layout}
        nodePath=""
        worktreeId={worktreeId}
        focusedGroupId={focusedGroupId}
        isWorktreeActive={isWorktreeActive}
        hasSplitGroups={hasSplitGroups}
        edgesByGroupId={edgesByGroupId}
        reservedTopRightWidth={reservedTopRightWidth}
        touchesTopRight
        markdownAnnotationsEnabled={markdownAnnotationsEnabled}
        isTabDragActive={isTabDragActive}
        hoveredTabInsertion={hoveredTabInsertion}
      />
    </TabGroupMotion>
  )
}
