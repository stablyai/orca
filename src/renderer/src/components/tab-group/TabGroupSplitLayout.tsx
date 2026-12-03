import type { TabGroupLayoutNode } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { TabGroupSplitNodeTree } from './TabGroupSplitNodeTree'
import { WorkspaceTabDragLayer } from './WorkspaceTabDragLayer'
import { BotHomeChat } from '../bots/BotHomeChat'
import { isFramedTabGroupWorkspace } from './panel/tab-group-frame'

// Strip spacers that reserve window-control room shrink by the card's offset from the window edge.
const FRAMED_ROOT_STYLE: React.CSSProperties & Record<`--${string}`, string> = {
  '--group-frame-edge-inset': 'calc(var(--card-gutter) + 1px)'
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
  return (
    <WorkspaceTabDragLayer worktreeId={worktreeId} enabled={isWorktreeActive}>
      {({ isTabDragActive, hoveredTabInsertion, setDragRootNode }) => (
        /* Keep the drag strip outside resize panes: 4px aligns the 36px header; framed, it is the top gutter.
           Unframed, the wrapper owns the theme-gated sidebar seam; framed cards need none. */
        <div
          ref={setDragRootNode}
          className={`flex flex-col flex-1 min-w-0 min-h-0 overflow-hidden${
            framed ? '' : ' workspace-sidebar-seam'
          }`}
          style={framed ? FRAMED_ROOT_STYLE : undefined}
          data-framed-tab-groups={framed && isWorktreeActive ? '' : undefined}
        >
          <div
            className={`workspace-tab-drag-strip shrink-0 ${
              framed ? 'is-card-gutter h-card-gutter' : 'h-[4px] bg-tab-bar'
            }`}
            data-terminal-focus-release-surface="true"
          />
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
