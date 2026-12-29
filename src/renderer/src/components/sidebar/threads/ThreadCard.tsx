import { memo, useLayoutEffect, useRef, type ReactNode } from 'react'
import { Check, ChevronRight, Folder, House, RotateCcw } from 'lucide-react'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import { AgentStateDot } from '@/components/agent/status/AgentStateDot'
import {
  RepoMark,
  RepoMarkView,
  useRepoMarkAppearance,
  type RepoMarkRepo
} from '@/components/repo/RepoMark'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useThreadDisplay } from './ThreadDisplayMenu'
import { Button } from '@/components/ui/button'
import { formatUiShortTimeAgo } from '@/i18n/short-time-ago'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useNowSnapshot } from '@/lib/window-activity/use-now'
import { formatAgentTypeLabel } from '../../../../../shared/agent-status/presentation/agent-type-label'
import {
  activityThreadStatusId,
  threadAgentStateLabel
} from '../../activity/threads/activity-thread-presentation'
import type { SidebarThread as AgentPaneThread } from './thread-history'
import type { ThreadGroupDescriptor } from './thread-groups'
import type { AgentListStatus as ActivityThreadStatusId } from '../../../../../shared/agent-status/presentation/agent-list-status'

export function ThreadDoneButton({
  done,
  label,
  title,
  onClick
}: {
  done: boolean
  label: string
  title: string
  onClick: React.MouseEventHandler<HTMLButtonElement>
}) {
  const Icon = done ? RotateCcw : Check
  return (
    // Not display:none, which would drop focus as Tab leaves the row.
    <span className="absolute -my-0.5 flex opacity-0 group-hover/thread:pointer-events-auto group-hover/thread:static group-hover/thread:opacity-100 group-has-focus-visible/thread:pointer-events-auto group-has-focus-visible/thread:static group-has-focus-visible/thread:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:static pointer-coarse:opacity-100">
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost-muted"
            size="icon-xs"
            aria-label={title ? `${label}: ${title}` : label}
            onClick={onClick}
          >
            <Icon className="size-3.5" />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="right" sideOffset={6}>
          {label}
        </TooltipContent>
      </Tooltip>
    </span>
  )
}

// A finished agent is not a Done thread, so it gets an unread dot instead of a check.
function ThreadStatusMark({ state, unread }: { state: ActivityThreadStatusId; unread: boolean }) {
  if (state !== 'done') {
    return <AgentStateDot state={state} title={null} unread={unread} />
  }
  return unread ? (
    <span className="flex size-2.5 items-center justify-center">
      <span className="size-1.5 rounded-full bg-unread" />
    </span>
  ) : null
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
  const display = useThreadDisplay()
  const showTime = display.timestamp && thread.latestTimestamp > 0
  const timestamp = useNowSnapshot(
    30000,
    (now) => (showTime ? formatUiShortTimeAgo(thread.latestTimestamp, locale, now) : ''),
    showTime
  )
  const project = thread.repo?.displayName
  const workspace = home
    ? t('threads.home', 'No project')
    : thread.worktree.displayName?.trim() || thread.worktree.branch?.trim()
  const taskTitle =
    thread.paneTitle.trim() || workspace || project || t('threads.untitled', 'New thread')
  const location = [project, workspace !== project && workspace].filter(Boolean).join(' · ')
  const badgeRepo = display.projectBadge && thread.repo
  const showProject = display.projectName || (display.workspaceName && !workspace)
  const subtitle = [
    showProject && project,
    display.workspaceName && !home && (!showProject || workspace !== project) && workspace
  ]
    .filter(Boolean)
    .join(' · ')
  const pending = !thread.latestEvent && !thread.currentAgentState && !thread.paneEntry
  const status = thread.saved?.pendingClose
    ? t('threads.stopUnconfirmed', 'Could not confirm the agent stopped. Retry Delete thread.')
    : thread.saved
      ? t('threads.closed', 'Closed')
      : pending
        ? t('threads.open', 'Open')
        : null
  const state = activityThreadStatusId(thread)
  const label =
    status ??
    (state === 'done'
      ? thread.unread
        ? t('threads.finishedUnread', 'Agent finished · Unread')
        : t('threads.finished', 'Agent finished')
      : threadAgentStateLabel(thread, t))
  const agent = formatAgentTypeLabel(thread.agentType)
  const showState = !pending && state !== 'idle'
  return (
    <div
      className={cn(
        'group/thread worktree-agent-row-hover relative rounded-md text-[13px]',
        selected && 'bg-worktree-sidebar-accent'
      )}
    >
      {/* A sibling of the action, since buttons cannot nest. */}
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            data-thread-target=""
            aria-current={selected || undefined}
            data-current={selected || undefined}
            aria-label={[taskTitle, agent, location, label].filter(Boolean).join(', ')}
            onClick={() => open(thread)}
            className="absolute inset-0 cursor-pointer rounded-md focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-worktree-sidebar-ring"
          />
        </TooltipTrigger>
        <TooltipContent
          side="right"
          align="start"
          sideOffset={14}
          variant="notice-card"
          className="pointer-events-none"
          showArrow={false}
        >
          <div className="space-y-2.5 wrap-anywhere">
            <div className="space-y-1">
              <div className="text-[13px] font-semibold leading-5">{taskTitle}</div>
              {location && (
                <div className="flex items-center gap-1.5 text-muted-foreground">
                  {thread.repo && <RepoMark repo={thread.repo} />}
                  <span>{location}</span>
                </div>
              )}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2">
              <span className="inline-flex items-center gap-1.5">
                <AgentTypeIcon agentType={thread.agentType} size={14} />
                {agent}
              </span>
              <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                {showState && !thread.saved && (
                  <ThreadStatusMark state={state} unread={thread.unread} />
                )}
                {label}
              </span>
            </div>
          </div>
        </TooltipContent>
      </Tooltip>
      <div className="pointer-events-none relative flex items-start gap-1.5 py-1.5 pl-3 pr-2">
        {badgeRepo && <RepoMark repo={badgeRepo} className="mt-0.5" />}
        {display.agentIcon && (
          <span aria-hidden className="flex h-5 shrink-0 items-center">
            <AgentTypeIcon agentType={thread.agentType} size={14} />
          </span>
        )}
        <div className="min-w-0 flex-1">
          <span className="flex h-5 items-center gap-1.5">
            <span
              aria-hidden
              className={cn(
                'min-w-0 flex-1 truncate',
                thread.unread
                  ? 'font-medium text-foreground'
                  : selected
                    ? 'text-foreground'
                    : 'text-foreground/70'
              )}
            >
              {taskTitle}
            </span>
            {action}
            {showTime && (
              <span
                aria-hidden
                className={cn(
                  'shrink-0 text-2xs tabular-nums',
                  selected ? 'text-foreground/80' : 'text-muted-foreground'
                )}
              >
                {timestamp}
              </span>
            )}
            {/* The empty slot keeps times aligned. */}
            {display.status && (
              <span aria-hidden className="flex size-2.5 shrink-0">
                {showState && <ThreadStatusMark state={state} unread={thread.unread} />}
              </span>
            )}
          </span>
          {subtitle && (
            <span aria-hidden className="mt-0.5 block truncate text-2xs text-muted-foreground">
              {subtitle}
            </span>
          )}
        </div>
      </div>
    </div>
  )
})

function ThreadGroupRepoMark({ repo }: { repo: RepoMarkRepo }) {
  const appearance = useRepoMarkAppearance(repo)
  // Mounting a collapsed group should never request a remote avatar or favicon.
  if (appearance.icon.type === 'image' && !appearance.icon.src.startsWith('data:')) {
    return <Folder aria-hidden className="size-3.5 shrink-0" />
  }
  return <RepoMarkView appearance={appearance} />
}

export function ThreadGroupHeader({
  group,
  collapseKey,
  count,
  collapsed,
  containsSelected = false,
  first = false,
  onToggle,
  onMount
}: {
  group: ThreadGroupDescriptor
  collapseKey: string
  count: number
  collapsed: boolean
  containsSelected?: boolean
  first?: boolean
  onToggle: (button: HTMLButtonElement) => void
  onMount?: (collapseKey: string, button: HTMLButtonElement) => void
}) {
  const buttonRef = useRef<HTMLButtonElement>(null)
  const activeCollapsed = collapsed && containsSelected
  useLayoutEffect(() => {
    if (buttonRef.current) {
      onMount?.(collapseKey, buttonRef.current)
    }
  }, [collapseKey, onMount])
  return (
    <div
      className={cn('bg-worktree-sidebar', !collapsed && 'sticky top-0 z-10', !first && 'pt-1.5')}
    >
      <button
        ref={buttonRef}
        type="button"
        data-thread-group-header={collapseKey}
        data-current={activeCollapsed || undefined}
        aria-current={activeCollapsed || undefined}
        aria-expanded={!collapsed}
        onClick={(event) => onToggle(event.currentTarget)}
        className={cn(
          'hover:bg-worktree-sidebar-accent flex h-7 w-full cursor-pointer items-center gap-1.5 rounded-md px-3 text-xs font-medium text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-worktree-sidebar-ring',
          activeCollapsed && 'bg-worktree-sidebar-accent text-foreground'
        )}
      >
        {group.kind === 'home' ? (
          <House aria-hidden className="size-3.5 shrink-0" />
        ) : group.repo ? (
          <ThreadGroupRepoMark repo={group.repo} />
        ) : (
          <Folder aria-hidden className="size-3.5 shrink-0" />
        )}
        <span className="flex min-w-0 flex-1 items-baseline gap-1 text-left">
          <span className="truncate">{group.label}</span>
          {group.sublabel && (
            <span className="truncate text-2xs font-normal text-muted-foreground/70">
              {group.sublabel}
            </span>
          )}
        </span>
        <span className="shrink-0 text-2xs font-normal tabular-nums">{count}</span>
        <ChevronRight className={cn('size-3.5 shrink-0', !collapsed && 'rotate-90')} />
      </button>
    </div>
  )
}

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
      disabled={count === 0}
      aria-expanded={expanded}
      onClick={onToggle}
      className="enabled:hover:bg-worktree-sidebar-accent flex h-7 w-full items-center gap-1.5 rounded-md px-3 text-xs font-medium text-muted-foreground enabled:hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-worktree-sidebar-ring"
    >
      {t('threads.done', 'Done')}
      <span className="text-2xs font-normal tabular-nums">{count}</span>
      {count > 0 && (
        <ChevronRight className={cn('ml-auto size-3.5 shrink-0', expanded && 'rotate-90')} />
      )}
    </button>
  )
}
