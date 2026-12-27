import type { ReactElement } from 'react'
import { ActivityThreadHoverCard } from '@/components/activity/thread-preview/activity-thread-hover-card'
import type { SidebarThread } from '../thread-record'
import type { useThreadRowFacts } from './thread-row-facts'
import { ThreadMarkGlyph } from './ThreadMarkGlyph'
import { ThreadAgentIcon } from './ThreadRowMarks'

/** Activity's thread card, in the words of the row it opens from. */
export function ThreadHoverCard({
  thread,
  facts: { title, workspace, agent, status, mark },
  suppressed,
  children
}: {
  thread: SidebarThread
  facts: Pick<
    ReturnType<typeof useThreadRowFacts>,
    'title' | 'workspace' | 'agent' | 'status' | 'mark'
  >
  suppressed: boolean
  children: ReactElement
}): React.JSX.Element {
  return (
    <ActivityThreadHoverCard
      thread={thread}
      facts={{
        title,
        workspace,
        agent,
        agentIcon: <ThreadAgentIcon thread={thread} />,
        status,
        statusMark: mark ? <ThreadMarkGlyph mark={mark} /> : null
      }}
      // The row itself opens the thread there.
      canJumpToWorkspace={false}
      suppressed={suppressed}
    >
      {children}
    </ActivityThreadHoverCard>
  )
}
