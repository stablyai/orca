import type { ReactElement } from 'react'
import { ActivityThreadHoverCard } from '@/components/activity/thread-preview/activity-thread-hover-card'
import { ForkMarkedName } from '@/components/native-chat/fork/ForkMarkedName'
import type { SidebarThread } from '../thread-record'
import { threadAgentStatus, type ThreadMark } from './thread-mark'
import type { useThreadRowFacts } from './thread-row-facts'
import { ThreadMarkGlyph } from './ThreadMarkGlyph'
import { ThreadAgentIcon } from './ThreadRowMarks'

const MARK_TEXT_CLASS: Record<ThreadMark, string> = {
  working: 'text-agent-working-text',
  monitoring: 'text-agent-working-text',
  blocked: 'text-agent-question-text',
  waiting: 'text-agent-question-text',
  permission: 'text-agent-question-text',
  limited: 'text-agent-question-text',
  done: 'text-status-success',
  unread: 'text-muted-foreground',
  woke: 'text-foreground',
  failed: 'text-destructive',
  unverifiable: 'text-status-warning-text',
  unconfirmed: 'text-status-warning-text',
  interrupted: 'text-muted-foreground',
  idle: 'text-muted-foreground'
}

function statusClassName(thread: SidebarThread, mark: ThreadMark | undefined): string {
  if (mark) {
    return MARK_TEXT_CLASS[mark]
  }
  if (thread.saved || thread.plainTerminal) {
    return 'text-muted-foreground'
  }
  return threadAgentStatus(thread) === 'done' ? 'text-status-success' : 'text-muted-foreground'
}

/** Activity's thread card, in the words of the row it opens from. */
export function ThreadHoverCard({
  thread,
  facts: { title, forked, workspace, elsewhere, agent, status, mark },
  suppressed,
  children
}: {
  thread: SidebarThread
  facts: Pick<
    ReturnType<typeof useThreadRowFacts>,
    'title' | 'forked' | 'workspace' | 'elsewhere' | 'agent' | 'status' | 'mark'
  >
  suppressed: boolean
  children: ReactElement
}): React.JSX.Element {
  return (
    <ActivityThreadHoverCard
      thread={thread}
      facts={{
        title: forked ? <ForkMarkedName name={title} /> : title,
        workspace: [workspace, elsewhere].filter(Boolean).join(' · '),
        agent,
        agentIcon: <ThreadAgentIcon thread={thread} />,
        status,
        statusClassName: statusClassName(thread, mark),
        // The row already shows the working spinner right beside the card.
        statusMark: mark && mark !== 'working' ? <ThreadMarkGlyph mark={mark} /> : null
      }}
      // The row itself opens the thread there.
      canJumpToWorkspace={false}
      suppressed={suppressed}
    >
      {children}
    </ActivityThreadHoverCard>
  )
}
