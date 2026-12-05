import type { TabGroupLayoutNode } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { useAppStore } from '../../store/index'
import TabGroupPanel, { type TabGroupHostChrome } from './TabGroupPanel'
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

import { ResizeHandle } from '../pane-resize/PaneSplitResizeHandle'

const MAIN_WINDOW_CHROME: TabGroupHostChrome = { kind: 'main-window' }
const FLOATING_CONTROLS_STRIP_MIN_WIDTH = 208

function subtreeTouchesTopRight(
  node: TabGroupLayoutNode,
  edgesByGroupId: ReadonlyMap<string, TabGroupEdgeTouch>
): boolean {
  if (node.type === 'leaf') {
    const edges = edgesByGroupId.get(node.groupId) ?? ALL_OUTER_EDGES
    return edges.top && edges.right
  }
  return (
    subtreeTouchesTopRight(node.first, edgesByGroupId) ||
    subtreeTouchesTopRight(node.second, edgesByGroupId)
  )
}

function SplitNode({
  node,
  nodePath,
  worktreeId,
  focusedGroupId,
  isWorktreeActive,
  hasSplitGroups,
  edgesByGroupId,
  hostChrome,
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
  hostChrome: TabGroupHostChrome
  markdownAnnotationsEnabled: boolean
  isTabDragActive: boolean
  hoveredTabInsertion: HoveredTabInsertion | null
}): React.JSX.Element {
  const setTabGroupSplitRatio = useAppStore((state) => state.setTabGroupSplitRatio)
  const recordFeatureInteraction = useAppStore((state) => state.recordFeatureInteraction)

  if (node.type === 'leaf') {
    const edges = edgesByGroupId.get(node.groupId) ?? ALL_OUTER_EDGES
    // A teammate's workspace keeps that space in its viewing row above the strips.
    const reserveSidebarHeaderSpace =
      hostChrome.kind === 'main-window' && !isPersonWorkspaceKey(worktreeId)
    return (
      <TabGroupPanel
        groupId={node.groupId}
        worktreeId={worktreeId}
        isVisible={isWorktreeActive}
        // Retain hidden PTYs/layouts, but grant global terminal shortcuts only to the visible focused group.
        isFocused={isWorktreeActive && node.groupId === focusedGroupId}
        hasSplitGroups={hasSplitGroups}
        hostChrome={hostChrome}
        markdownAnnotationsEnabled={markdownAnnotationsEnabled}
        touchesTopRight={edges.top && edges.right}
        reserveClosedExplorerToggleSpace={reserveSidebarHeaderSpace && edges.top && edges.right}
        reserveCollapsedSidebarHeaderSpace={reserveSidebarHeaderSpace && edges.top && edges.left}
        isTabDragActive={isTabDragActive}
        hoveredTabInsertion={
          hoveredTabInsertion?.groupId === node.groupId ? hoveredTabInsertion : null
        }
      />
    )
  }

  const isHorizontal = node.direction === 'horizontal'
  const ratio = node.ratio ?? 0.5
  const secondPaneMinWidth =
    isHorizontal &&
    hostChrome.kind === 'floating-panel' &&
    subtreeTouchesTopRight(node.second, edgesByGroupId)
      ? FLOATING_CONTROLS_STRIP_MIN_WIDTH
      : undefined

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
          hostChrome={hostChrome}
          markdownAnnotationsEnabled={markdownAnnotationsEnabled}
          isTabDragActive={isTabDragActive}
          hoveredTabInsertion={hoveredTabInsertion}
        />
      </div>
      <ResizeHandle
        direction={node.direction}
        // Groups resize from the whole 6px seam between their cards.
        gutter
        secondPaneMinWidth={secondPaneMinWidth}
        onResizeStart={() => recordFeatureInteraction('terminal-panes')}
        onRatioChange={(nextRatio) =>
          ORCA_LAYOUT_OWNER_IS_MAIN
            ? setGroupRatioThroughLayoutOwner(worktreeId, nodePath, nextRatio)
            : setTabGroupSplitRatio(worktreeId, nodePath, nextRatio)
        }
      />
      {/* Reserve room for the floating controls, grip, and tab strip at the far-right edge. */}
      <div
        className="flex min-w-0 min-h-0 overflow-hidden"
        style={{ flex: `${1 - ratio} 1 0%`, minWidth: secondPaneMinWidth }}
      >
        <SplitNode
          node={node.second}
          nodePath={nodePath.length > 0 ? `${nodePath}.second` : 'second'}
          worktreeId={worktreeId}
          focusedGroupId={focusedGroupId}
          isWorktreeActive={isWorktreeActive}
          hasSplitGroups={hasSplitGroups}
          edgesByGroupId={edgesByGroupId}
          hostChrome={hostChrome}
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
  hostChrome = MAIN_WINDOW_CHROME,
  markdownAnnotationsEnabled = true
}: {
  layout: TabGroupLayoutNode
  worktreeId: string
  focusedGroupId?: string
  isWorktreeActive: boolean
  isTabDragActive: boolean
  hoveredTabInsertion: HoveredTabInsertion | null
  hostChrome?: TabGroupHostChrome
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
      hostChrome={hostChrome}
      markdownAnnotationsEnabled={markdownAnnotationsEnabled}
      isTabDragActive={isTabDragActive}
      hoveredTabInsertion={hoveredTabInsertion}
    />
  )
}
