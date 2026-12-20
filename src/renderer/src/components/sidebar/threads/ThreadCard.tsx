import { memo, type ReactNode } from 'react'
import {
  Check,
  ChevronRight,
  Folder,
  GitBranch,
  House,
  Laptop,
  RotateCcw,
  Server
} from 'lucide-react'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import { AgentStateDot, agentStateLabel } from '@/components/agent/status/AgentStateDot'
import { RepoMark } from '@/components/repo/RepoMark'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useThreadDisplay } from './ThreadDisplayMenu'
import {
  reviewSpokenLabel,
  ThreadReviewBadge,
  useThreadMachine,
  useThreadReview
} from './thread-card-meta'
import { Button } from '@/components/ui/button'
import { formatUiShortTimeAgo } from '@/i18n/short-time-ago'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { branchName } from '@/lib/source-control/branches/branch-name'
import { useNowSnapshot } from '@/lib/window-activity/use-now'
import { formatAgentTypeLabel } from '../../../../../shared/agent-status/presentation/agent-type-label'
import {
  activityThreadStatusId,
  threadAgentStateLabel
} from '../../activity/threads/activity-thread-presentation'
import type { SidebarThread as AgentPaneThread } from './thread-history'
import type { AgentListStatus as ActivityThreadStatusId } from '../../../../../shared/agent-status/presentation/agent-list-status'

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
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant="ghost-muted" size="icon-xs" aria-label={label} onClick={onClick}>
          <Icon className="size-3.5" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="right" className="max-w-64 wrap-anywhere" sideOffset={6}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

// Live and unread states show a short colored label where the time would be.
function threadHeadline(
  state: ActivityThreadStatusId,
  unread: boolean,
  t: Translate
): { label: string; tone: string } | null {
  switch (state) {
    case 'working':
      return { label: agentStateLabel('working', t), tone: 'text-agent-working-text' }
    case 'monitoring':
      return { label: t('threads.monitoring', 'Monitoring'), tone: 'text-agent-working-text' }
    case 'waiting':
    case 'blocked':
    case 'permission':
      return { label: t('threads.needsYou', 'Needs you'), tone: 'text-agent-question-text' }
    case 'failed':
      return { label: agentStateLabel('failed', t), tone: 'text-destructive' }
    case 'done':
      return unread ? { label: agentStateLabel('done', t), tone: 'text-status-success' } : null
    case 'interrupted':
    case 'unverifiable':
    case 'unconfirmed':
    case 'idle':
      return null
  }
}

export const ThreadCard = memo(function ThreadCard({
  thread,
  selected,
  action,
  home = false,
  done = false,
  localName = null,
  open
}: {
  thread: AgentPaneThread
  selected: boolean
  home?: boolean
  done?: boolean
  localName?: string | null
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
    ? t('threads.home', 'Home')
    : thread.worktree.displayName?.trim() || thread.worktree.branch?.trim()
  const taskTitle =
    thread.paneTitle.trim() || workspace || project || t('threads.untitled', 'New thread')
  const pending = !thread.latestEvent && !thread.currentAgentState && !thread.paneEntry
  const status = thread.saved?.pendingClose
    ? t('threads.stopUnconfirmed', 'Could not confirm the agent stopped. Retry Delete thread.')
    : thread.saved
      ? t('threads.closed', 'Closed')
      : pending
        ? t('threads.open', 'Open')
        : threadAgentStateLabel(thread, t)
  const state = activityThreadStatusId(thread)
  const agent = formatAgentTypeLabel(thread.agentType)
  const showState = !pending && state !== 'idle'
  // A failed stop needs the user to retry Delete, so it shows even with status hidden.
  const headline = thread.saved?.pendingClose
    ? { label: agentStateLabel('unconfirmed', t), tone: 'text-destructive' }
    : display.status && showState && !thread.saved
      ? threadHeadline(state, thread.unread, t)
      : null
  // Other states keep their glyph beside the time; a read finish shows the time alone.
  const glyph = display.status && showState && !headline && state !== 'done'
  const muted = done || Boolean(thread.saved)
  const review = useThreadReview(thread.worktree, thread.repo)
  const machine = useThreadMachine(thread.worktree, thread.repo, localName)
  const MachineIcon = machine?.local ? Laptop : Server
  const marks = cn(
    'transition-[opacity,filter] motion-reduce:transition-none',
    !selected &&
      'opacity-50 grayscale group-hover/thread:opacity-100 group-hover/thread:grayscale-0 group-has-focus-visible/thread:opacity-100 group-has-focus-visible/thread:grayscale-0'
  )
  const branch = thread.worktree.branch ? branchName(thread.worktree.branch).trim() : ''
  // Show where the agent works: the branch, else the folder workspace, else Home.
  const named = home ? workspace : branch || workspace
  // A folder workspace usually carries its project's name; don't print it twice.
  const place =
    display.workspaceName &&
    named &&
    !(display.projectName && named.toLowerCase() === project?.toLowerCase())
      ? named
      : undefined
  const PlaceIcon = home ? House : branch ? GitBranch : Folder
  const projectMark =
    display.projectBadge && thread.repo ? <RepoMark repo={thread.repo} className={marks} /> : null
  const topLine = Boolean(projectMark || (display.projectName && project) || place)
  // One slot: the action fades in over the status or time, so hover never reflows the row.
  const trailing = (
    <span className="relative ml-auto flex h-5 min-w-6 items-center justify-end">
      <span
        aria-hidden
        className={cn(
          'inline-flex min-w-0 items-center gap-1 text-xs tabular-nums transition-opacity motion-reduce:transition-none',
          action &&
            'pointer-fine:group-hover/thread:opacity-0 pointer-fine:group-has-focus-visible/thread:opacity-0'
        )}
      >
        {headline ? (
          <span className={cn('inline-flex min-w-0 items-center gap-1 font-medium', headline.tone)}>
            {/* A failed stop is about the delete, not the agent's last state. */}
            {!thread.saved && <AgentStateDot state={state} title={null} unread={thread.unread} />}
            <span className="truncate">{headline.label}</span>
          </span>
        ) : (
          <>
            {glyph && <AgentStateDot state={state} title={null} unread={thread.unread} />}
            {showTime && <span className="text-muted-foreground">{timestamp}</span>}
          </>
        )}
      </span>
      {/* icon-xs centres a 14px glyph in 24px; pull it out 5px so it lines up with the agent icon. */}
      {action && (
        <span className="pointer-events-none absolute inset-y-0 -right-[5px] flex items-center opacity-0 transition-opacity group-hover/thread:pointer-events-auto group-hover/thread:opacity-100 group-has-focus-visible/thread:pointer-events-auto group-has-focus-visible/thread:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:static pointer-coarse:ml-1 pointer-coarse:opacity-100 motion-reduce:transition-none">
          {action}
        </span>
      )}
    </span>
  )
  return (
    <div className="py-px">
      <div
        className={cn(
          'group/thread worktree-agent-row-hover relative rounded-lg text-[13px]',
          selected && 'bg-worktree-sidebar-accent'
        )}
      >
        {/* A sibling of the action, since buttons cannot nest. */}
        <button
          type="button"
          data-thread-target=""
          aria-current={selected || undefined}
          data-current={selected || undefined}
          aria-label={[
            taskTitle,
            project,
            // Spoken in full even when the row hides them.
            named !== project && named,
            workspace !== named && workspace !== project && workspace,
            machine?.label,
            review && reviewSpokenLabel(review, t),
            agent,
            status
          ]
            .filter(Boolean)
            .join(', ')}
          onClick={() => open(thread)}
          className="absolute inset-0 cursor-pointer rounded-lg focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-worktree-sidebar-ring"
        />
        <div className="pointer-events-none relative flex flex-col gap-0.5 px-2.5 py-2">
          {topLine ? (
            <div className="flex h-5 min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
              {projectMark}
              {display.projectName && project && (
                <span aria-hidden className="max-w-[45%] min-w-0 truncate">
                  {project}
                </span>
              )}
              {/* The place takes only the room left, so the status label keeps priority. */}
              {place && (
                <span
                  aria-hidden
                  className="flex min-w-3.5 flex-1 items-center gap-1 overflow-hidden"
                >
                  <PlaceIcon className="size-3.5 shrink-0" />
                  <span className="truncate">{place}</span>
                </span>
              )}
              {trailing}
            </div>
          ) : null}
          <div className="flex h-5 min-w-0 items-center gap-1.5">
            <span
              aria-hidden
              className={cn(
                'min-w-0 flex-1 truncate',
                muted
                  ? 'text-muted-foreground group-hover/thread:text-foreground'
                  : thread.unread
                    ? 'font-medium text-foreground'
                    : selected
                      ? 'text-foreground'
                      : 'text-foreground/80'
              )}
            >
              {taskTitle}
            </span>
            {!topLine && trailing}
          </div>
          {(machine || review || display.agentIcon) && (
            <div
              aria-hidden
              className="flex h-5 min-w-0 items-center gap-2 text-xs text-muted-foreground"
            >
              {machine && (
                <span className="flex min-w-0 items-center gap-1.5">
                  <MachineIcon className="size-3.5 shrink-0" />
                  <span className="truncate">{machine.label}</span>
                </span>
              )}
              <span className="ml-auto flex shrink-0 items-center gap-2">
                {review && <ThreadReviewBadge review={review} />}
                {display.agentIcon && (
                  <span className={cn('flex items-center', marks)}>
                    <AgentTypeIcon agentType={thread.agentType} size={14} />
                  </span>
                )}
              </span>
            </div>
          )}
        </div>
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
