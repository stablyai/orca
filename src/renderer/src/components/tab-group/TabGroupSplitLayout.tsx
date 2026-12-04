import type { TabGroupLayoutNode } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { TabGroupSplitNodeTree } from './TabGroupSplitNodeTree'
import { WorkspaceTabDragLayer } from './WorkspaceTabDragLayer'
import { BotHomeChat } from '../bots/BotHomeChat'
import { isFramedTabGroupWorkspace } from './panel/tab-group-frame'
import { useAppStore } from '../../store/index'

// Strip spacers that reserve window-control room shrink by the card's offset from the window edge.
const FRAMED_ROOT_STYLE: React.CSSProperties & Record<`--${string}`, string> = {
  '--group-frame-edge-inset': 'var(--card-gutter)'
}
const COLLAPSED_SIDEBAR_HEADER_CAP_STYLE: React.CSSProperties & { WebkitAppRegion: string } = {
  width: 'var(--collapsed-sidebar-header-width)',
  WebkitAppRegion: 'no-drag'
}
const RIGHT_TITLEBAR_CAP_STYLE: React.CSSProperties & { WebkitAppRegion: string } = {
  width: 'calc(40px + var(--window-controls-width, 0px))',
  WebkitAppRegion: 'no-drag'
}

/** Compose main-window chrome around the shared drag scope/tree; other hosts supply their own chrome. */
export default function TabGroupSplitLayout({
  layout,
  worktreeId,
  focusedGroupId,
  isWorktreeActive
}: {
  layout: TabGroupLayoutNode
  worktreeId: string
  focusedGroupId?: string
  isWorktreeActive: boolean
}): React.JSX.Element {
  const framed = isFramedTabGroupWorkspace(worktreeId, layout.type === 'split')
  const sidebarOpen = useAppStore((state) => state.sidebarOpen)
  const rightSidebarOpen = useAppStore((state) => state.rightSidebarOpen)
  return (
    <WorkspaceTabDragLayer worktreeId={worktreeId} enabled={isWorktreeActive}>
      {({ isTabDragActive, hoveredTabInsertion, setDragRootNode }) => (
        /* Framed groups get an outer top gutter; an unframed strip owns the full --app-header-height so its pills center vertically.
           Unframed, the wrapper owns the theme-gated sidebar seam; framed tiles sit on a recessed canvas instead. */
        <div
          ref={setDragRootNode}
          className={`flex flex-col flex-1 min-w-0 min-h-0 overflow-hidden ${
            framed ? 'tab-group-card-canvas' : 'workspace-sidebar-seam'
          }`}
          style={framed ? FRAMED_ROOT_STYLE : undefined}
          data-framed-tab-groups={framed && isWorktreeActive ? '' : undefined}
        >
          {framed ? (
            <div
              className="flex h-card-gutter shrink-0 justify-between"
              data-terminal-focus-release-surface="true"
            >
              {/* Why: app regions resolve in DOM order, so this later drag strip would take the top edge of the
                  floating titlebar buttons above it; no-drag caps hand those pixels back. */}
              <div style={sidebarOpen ? undefined : COLLAPSED_SIDEBAR_HEADER_CAP_STYLE} />
              <div style={rightSidebarOpen ? undefined : RIGHT_TITLEBAR_CAP_STYLE} />
            </div>
          ) : null}
          <div
            className={`flex flex-1 min-w-0 min-h-0 overflow-hidden${
              framed ? ' px-card-gutter pb-card-gutter' : ''
            }`}
          >
            <TabGroupSplitNodeTree
              layout={layout}
              worktreeId={worktreeId}
              focusedGroupId={focusedGroupId}
              isWorktreeActive={isWorktreeActive}
              isTabDragActive={isTabDragActive}
              hoveredTabInsertion={hoveredTabInsertion}
            />
          </div>
          {isWorktreeActive ? <BotHomeChat workspaceId={worktreeId} /> : null}
        </div>
      )}
    </WorkspaceTabDragLayer>
  )
}
