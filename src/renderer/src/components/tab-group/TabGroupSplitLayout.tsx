import type { TabGroupLayoutNode } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { TabGroupSplitNodeTree } from './TabGroupSplitNodeTree'
import { WorkspaceTabDragLayer } from './WorkspaceTabDragLayer'
import { BotHomeChat } from '../bots/BotHomeChat'
import { TeammateViewingRow } from '../bots/people/TeammateViewingRow'
import { isPersonWorkspaceKey } from '../../../../shared/workspace/identity/person-workspace-key'

/** Compose main-window chrome around the shared drag scope/tree; other hosts supply their own chrome. */
export default function TabGroupSplitLayout({
  layout,
  worktreeId,
  focusedGroupId,
  isWorktreeActive,
  isWorktreeFocused = isWorktreeActive,
  touchesWindowTop = true
}: {
  layout: TabGroupLayoutNode
  worktreeId: string
  focusedGroupId?: string
  isWorktreeActive: boolean
  isWorktreeFocused?: boolean
  touchesWindowTop?: boolean
}): React.JSX.Element {
  const isTeammateWorkspace = isPersonWorkspaceKey(worktreeId)
  const showTeammateBanner = isTeammateWorkspace && isWorktreeActive
  return (
    <WorkspaceTabDragLayer worktreeId={worktreeId} enabled={isWorktreeActive}>
      {({ isTabDragActive, hoveredTabInsertion, setDragRootNode }) => (
        /* One app canvas behind every group: the strips, the 6px seams and the area around pane cards. */
        <div
          ref={setDragRootNode}
          data-has-top-banner={showTeammateBanner ? '' : undefined}
          className="tab-group-canvas flex flex-col flex-1 min-w-0 min-h-0 overflow-hidden workspace-sidebar-seam"
        >
          {/* A teammate's workspace: one row across every strip says whose it is, and drags the window. */}
          {showTeammateBanner ? <TeammateViewingRow view={worktreeId} /> : null}
          <div
            data-teammate-split-body={showTeammateBanner ? '' : undefined}
            className="flex flex-1 min-w-0 min-h-0 overflow-hidden"
          >
            <TabGroupSplitNodeTree
              layout={layout}
              worktreeId={worktreeId}
              focusedGroupId={focusedGroupId}
              isWorktreeActive={isWorktreeActive}
              isWorktreeFocused={isWorktreeFocused}
              isTabDragActive={isTabDragActive}
              hoveredTabInsertion={hoveredTabInsertion}
              rootTouchesTopEdge={touchesWindowTop}
            />
          </div>
          {isWorktreeActive && !isTeammateWorkspace ? (
            <BotHomeChat workspaceId={worktreeId} />
          ) : null}
        </div>
      )}
    </WorkspaceTabDragLayer>
  )
}
