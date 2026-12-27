import { Terminal } from 'lucide-react'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import type { UnifiedSidebarView } from '#shared/settings/unified-sidebar-view'
import type { SidebarThread } from '../thread-record'
import { ThreadReviewMark } from './ThreadReviewMark'

/** The pull request of a thread's workspace, then the thread's agent. */
export function ThreadRowMarks({
  thread,
  view
}: {
  thread: SidebarThread
  view: UnifiedSidebarView
}): React.JSX.Element {
  const { repo, worktree } = thread
  return (
    <>
      {view.reviews && repo && worktree.branch ? (
        <ThreadReviewMark
          worktree={worktree}
          repo={repo}
          // Without its project's line, a row's status shares this one.
          numbered={view.threadRows === 'detailed' && view.projectName}
        />
      ) : null}
      {view.agentIcon ? (
        <span
          aria-hidden
          className="flex h-5 shrink-0 items-center justify-center text-muted-foreground"
        >
          {thread.plainTerminal ? (
            <Terminal className="size-3.5" />
          ) : (
            <AgentTypeIcon agentType={thread.agentType} size={14} />
          )}
        </span>
      ) : null}
    </>
  )
}
