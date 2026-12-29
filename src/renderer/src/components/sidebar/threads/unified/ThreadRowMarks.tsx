import { Terminal } from 'lucide-react'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import type { UnifiedSidebarView } from '#shared/settings/unified-sidebar-view'
import type { SidebarThread } from '../thread-record'
import { ThreadOfflineMark } from './ThreadWslMarks'
import { ThreadReviewMark } from './ThreadReviewMark'

export function ThreadAgentIcon({ thread }: { thread: SidebarThread }): React.JSX.Element {
  return thread.plainTerminal ? (
    <Terminal className="size-3.5" />
  ) : (
    <AgentTypeIcon monochrome agentType={thread.agentType} size={14} />
  )
}

/** Whether the thread is offline, the pull request of a thread's workspace, then the thread's agent. */
export function ThreadRowMarks({
  thread,
  offline,
  view
}: {
  thread: SidebarThread
  /** The ended WSL bridge left it offline, and no heading above says so. */
  offline: boolean
  view: UnifiedSidebarView
}): React.JSX.Element {
  const { repo, worktree } = thread
  return (
    <>
      {offline ? <ThreadOfflineMark worktree={worktree} repo={repo} /> : null}
      {view.reviews && repo && worktree.branch ? (
        <ThreadReviewMark worktree={worktree} repo={repo} />
      ) : null}
      {view.agentIcon ? (
        <span aria-hidden className="flex h-5 w-3.5 shrink-0 items-center justify-center">
          <ThreadAgentIcon thread={thread} />
        </span>
      ) : null}
    </>
  )
}
