import { Terminal } from 'lucide-react'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import { getWorktreeExecutionHostId } from '#shared/execution-host/execution-host'
import type { UnifiedSidebarView } from '#shared/settings/unified-sidebar-view'
import type { SidebarThread } from '../thread-record'
import { ThreadRowWslMark, type ThreadWslMark } from './ThreadWslMarks'
import { ThreadReviewMark } from './ThreadReviewMark'

export function ThreadAgentIcon({ thread }: { thread: SidebarThread }): React.JSX.Element {
  return thread.plainTerminal ? (
    <Terminal className="size-3.5" />
  ) : (
    <AgentTypeIcon
      monochrome
      agentType={thread.agentType}
      executionHostId={getWorktreeExecutionHostId(thread.worktree, thread.repo ?? undefined)}
      size={14}
    />
  )
}

/** The thread's WSL mark, the pull request of a thread's workspace, then the thread's agent. */
export function ThreadRowMarks({
  thread,
  wslMark,
  view
}: {
  thread: SidebarThread
  wslMark: ThreadWslMark | null
  view: UnifiedSidebarView
}): React.JSX.Element {
  const { repo, worktree } = thread
  return (
    <>
      {wslMark ? <ThreadRowWslMark mark={wslMark} worktree={worktree} repo={repo} /> : null}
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
