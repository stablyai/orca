import { ChevronDown } from 'lucide-react'
import { cn } from '@/lib/class-names'
import type { TaskPageGitHubRowGroups } from './task-page-github-row-groups'
import type { TaskPageGitHubListRow } from './use-task-page-github-pr-lanes'
import { getGitHubPRLaneLabels } from '../../task-page-localized-options'

export function TaskPageGitHubLaneHeader({
  row: { lane, count, collapsed },
  listing: { githubTaskGridClass, toggleGitHubPRLane }
}: {
  row: Extract<TaskPageGitHubListRow, { type: 'lane' }>
  listing: Pick<
    TaskPageGitHubRowGroups['githubListing'],
    'githubTaskGridClass' | 'toggleGitHubPRLane'
  >
}): React.JSX.Element {
  return (
    <button
      type="button"
      aria-expanded={!collapsed}
      data-github-pr-lane={lane}
      onClick={() => toggleGitHubPRLane(lane)}
      className={cn(
        // Share the rows' grid width so the band spans a horizontally scrolled table.
        'grid h-9 w-full cursor-pointer items-center bg-muted/35 rail-page-row-gutter text-left transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50',
        githubTaskGridClass
      )}
    >
      <span className="sticky left-(--rail-page-gutter) col-span-full flex w-max items-center gap-2">
        <ChevronDown
          aria-hidden="true"
          className={cn(
            'size-3 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none',
            collapsed && '-rotate-90'
          )}
        />
        <span className="text-[13px] font-medium text-foreground">
          {getGitHubPRLaneLabels()[lane]}
        </span>
        <span className="text-2xs tabular-nums text-muted-foreground">{count}</span>
      </span>
    </button>
  )
}
