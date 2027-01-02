import type { TabGroupLayoutNode } from '#shared/workspace-layout/tab-groups/tab-types'
import { TabGroupSplitNodeTree } from './TabGroupSplitNodeTree'
import { WorkspaceTabDragLayer } from './WorkspaceTabDragLayer'
import { BotHomeChat } from '../bots/home-chat/BotHomeChat'
import { BotMainConversationList } from '../bots/sidebar/rows/BotMainConversationList'
import { TeammateViewingRow } from '../bots/people/TeammateViewingRow'
import { TeammateWorkspaceNote } from '../bots/people/TeammateWorkspaceNote'
import { isPersonWorkspaceKey } from '#shared/workspace/identity/person-workspace-key'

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
          {isWorktreeActive && !isTeammateWorkspace ? (
            <BotMainConversationList workspaceId={worktreeId} />
          ) : null}
          <div
            data-teammate-split-body={showTeammateBanner ? '' : undefined}
            className="relative flex flex-1 min-w-0 min-h-0 overflow-hidden"
          >
            <TabGroupSplitNodeTree
              layout={layout}
              worktreeId={worktreeId}
              focusedGroupId={focusedGroupId}
              isWorktreeActive={isWorktreeActive}
              isTabDragActive={isTabDragActive}
              hoveredTabInsertion={hoveredTabInsertion}
            />
            {showTeammateBanner ? <TeammateWorkspaceNote view={worktreeId} /> : null}
          </div>
          {isWorktreeActive && !isTeammateWorkspace ? (
            <BotHomeChat workspaceId={worktreeId} />
          ) : null}
        </div>
      )}
    </WorkspaceTabDragLayer>
  )
}
