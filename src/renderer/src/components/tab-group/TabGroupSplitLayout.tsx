import { CurrentSideChatPanePlacement } from './CurrentSideChatPanePlacement'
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
  isWorktreeActive
}: {
  layout: TabGroupLayoutNode
  worktreeId: string
  focusedGroupId?: string
  isWorktreeActive: boolean
}): React.JSX.Element {
  return (
    <WorkspaceTabDragLayer worktreeId={worktreeId} enabled={isWorktreeActive}>
      {({ isTabDragActive, hoveredTabInsertion, setDragRootNode }) => (
        /* Keep the 4px drag strip outside resize panes to align the 36px header; the wrapper owns the single sidebar seam. */
        <div
          ref={setDragRootNode}
          className="workspace-sidebar-seam flex flex-col flex-1 min-w-0 min-h-0 overflow-hidden border-l border-worktree-sidebar-border"
        >
          {/* A teammate's workspace: one row across every strip says whose it is, and drags the window. */}
          {isPersonWorkspaceKey(worktreeId) ? (
            isWorktreeActive ? (
              <TeammateViewingRow view={worktreeId} />
            ) : null
          ) : (
            <div
              className="workspace-tab-drag-strip h-[4px] shrink-0 bg-tab-bar"
              data-terminal-focus-release-surface="true"
            />
          )}
          <div className="flex flex-1 min-w-0 min-h-0 overflow-hidden">
            <TabGroupSplitNodeTree
              layout={layout}
              worktreeId={worktreeId}
              focusedGroupId={focusedGroupId}
              isWorktreeActive={isWorktreeActive}
              isTabDragActive={isTabDragActive}
              hoveredTabInsertion={hoveredTabInsertion}
            />
          </div>
          {isWorktreeActive ? <CurrentSideChatPanePlacement worktreeId={worktreeId} /> : null}
          {isWorktreeActive && !isPersonWorkspaceKey(worktreeId) ? (
            <BotHomeChat workspaceId={worktreeId} />
          ) : null}
        </div>
      )}
    </WorkspaceTabDragLayer>
  )
}
