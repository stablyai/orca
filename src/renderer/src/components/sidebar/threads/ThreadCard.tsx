import { memo, type ReactNode } from 'react'
import { Check, RotateCcw, ChevronRight } from 'lucide-react'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import { AgentStateDot } from '@/components/agent/status/AgentStateDot'
import { Button } from '@/components/ui/button'
import { formatUiShortTimeAgo } from '@/i18n/short-time-ago'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useNow } from '@/lib/window-activity/use-now'
import { formatAgentTypeLabel } from '../../../../../shared/agent-status/presentation/agent-type-label'
import {
  activityThreadRowCopy,
  activityThreadStatusId,
  threadAgentStateLabel
} from '../../activity/threads/activity-thread-presentation'
import type { SidebarThread as AgentPaneThread } from './thread-history'

export function ThreadDoneButton({
  done,
  label,
  onClick
}: {
  done: boolean
  label: string
  onClick: React.MouseEventHandler<HTMLButtonElement>
}) {
  const Icon = done ? RotateCcw : Check
  return (
    <Button
      variant="ghost-muted"
      size="icon-xs"
      title={label}
      aria-label={label}
      className="pointer-events-auto -my-0.5 hidden group-hover/thread:inline-flex group-has-focus-visible/thread:inline-flex pointer-coarse:inline-flex"
      onClick={onClick}
    >
      <Icon className="size-3.5" />
    </Button>
  )
}

export const ThreadCard = memo(function ThreadCard({
  thread,
  selected,
  action,
  home = false,
  open
}: {
  thread: AgentPaneThread
  selected: boolean
  home?: boolean
  action?: ReactNode
  open: (thread: AgentPaneThread) => void
}) {
  const t = useTranslate()
  const locale = useIntlLocale()
  const now = useNow(30000)
  const { taskTitle, workspaceLabel, statusLine } = activityThreadRowCopy(thread, t)
  const project = thread.repo?.displayName
  const location = [project, workspaceLabel !== project ? workspaceLabel : null]
    .filter(Boolean)
    .join(' · ')
  // Home is the default place for a thread, so only other places get a second line.
  const folder = !thread.repo && !home ? workspaceLabel : null
  const pending = !thread.latestEvent && !thread.currentAgentState && !thread.paneEntry
  const status = thread.saved
    ? t('threads.closed', 'Closed')
    : pending
      ? t('threads.open', 'Open')
      : threadAgentStateLabel(thread, t)
  const state = activityThreadStatusId(thread)
  const agent = formatAgentTypeLabel(thread.agentType)
  return (
    <div
      className={cn(
        'group/thread worktree-agent-row-hover relative rounded-md text-[13px]',
        selected && 'bg-worktree-sidebar-accent'
      )}
    >
      {/* A sibling of the action, since buttons cannot nest. */}
      <button
        type="button"
        data-thread-target=""
        aria-current={selected || undefined}
        data-current={selected || undefined}
        aria-label={[taskTitle, agent, location, status].filter(Boolean).join(', ')}
        title={[taskTitle, location, agent, status, statusLine !== status ? statusLine : null]
          .filter(Boolean)
          .join('\n')}
        onClick={() => open(thread)}
        className="absolute inset-0 cursor-pointer rounded-md focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-worktree-sidebar-ring"
      />
      <div className="pointer-events-none relative py-1.5 pl-3 pr-2">
        <span className="flex h-5 items-center gap-1.5">
          <span aria-hidden className="flex shrink-0">
            <AgentTypeIcon agentType={thread.agentType} size={14} />
          </span>
          <span
            aria-hidden
            className={cn(
              'min-w-0 flex-1 truncate',
              thread.unread
                ? 'font-medium text-foreground'
                : selected
                  ? 'text-foreground'
                  : 'text-foreground/80'
            )}
          >
            {taskTitle}
          </span>
          {action}
          {thread.latestTimestamp > 0 && (
            <span
              aria-hidden
              className={cn(
                'shrink-0 text-2xs tabular-nums',
                selected ? 'text-foreground/80' : 'text-muted-foreground'
              )}
            >
              {formatUiShortTimeAgo(thread.latestTimestamp, locale, now)}
            </span>
          )}
          {/* The empty slot keeps times aligned. */}
          <span aria-hidden className="flex size-2.5 shrink-0">
            {!pending && state !== 'idle' && (
              <AgentStateDot state={state} title={null} unread={thread.unread} />
            )}
          </span>
        </span>
        {(thread.repo || folder) && (
          <span aria-hidden className="mt-0.5 flex min-w-0 pl-5 text-2xs text-muted-foreground">
            {thread.repo ? (
              <span className="max-w-full truncate rounded-[4px] border border-worktree-sidebar-border bg-worktree-sidebar-accent/55 px-1 text-3xs leading-3.5">
                {project}
              </span>
            ) : (
              <span className="truncate">{folder}</span>
            )}
          </span>
        )}
      </div>
    </div>
  )
})

export function DoneHeader({
  expanded,
  count,
  onToggle
}: {
  expanded: boolean
  count: number
  onToggle: () => void
}) {
  const t = useTranslate()
  return (
    <button
      type="button"
      data-thread-target=""
      aria-expanded={expanded}
      onClick={onToggle}
      className="worktree-agent-row-hover flex h-8 w-full items-center gap-1.5 rounded-md px-3 text-xs font-medium text-muted-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-worktree-sidebar-ring"
    >
      <ChevronRight className={cn('size-3.5', expanded && 'rotate-90')} />
      {t('threads.done', 'Done')}
      <span className="ml-auto text-2xs tabular-nums">{count}</span>
    </button>
  )
}
