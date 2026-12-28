import { Terminal } from 'lucide-react'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import type { UnifiedSidebarView } from '#shared/settings/unified-sidebar-view'
import type { SidebarThread } from '../thread-record'
import { ThreadReviewMark } from './ThreadReviewMark'

export function ThreadAgentIcon({ thread }: { thread: SidebarThread }): React.JSX.Element {
  return thread.plainTerminal ? (
    <Terminal className="size-[11px]" />
  ) : (
    <AgentTypeIcon agentType={thread.agentType} size={11} />
  )
}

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
        <ThreadReviewMark worktree={worktree} repo={repo} />
      ) : null}
      {view.agentIcon ? (
        <span
          aria-hidden
          className="flex h-5 w-3.5 shrink-0 items-center justify-center text-muted-foreground"
        >
          <ThreadAgentIcon thread={thread} />
        </span>
      ) : null}
    </>
  )
}
