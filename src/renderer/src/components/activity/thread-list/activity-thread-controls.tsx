import React from 'react'
import { ChevronDown } from 'lucide-react'
import { AgentStateDot } from '@/components/agent/status/AgentStateDot'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useNow } from '@/lib/window-activity/use-now'
import { cn } from '@/lib/class-names'
import {
  MAX_PROJECT_GROUP_HEADER_DEPTH,
  PROJECT_GROUP_HEADER_INDENT
} from '@/components/sidebar/worktree-list/rows/indentation'
import { formatUiShortTimeAgo } from '@/i18n/short-time-ago'
import {
  formatAbsoluteDate,
  activityThreadStatusId,
  formatRelativeTime,
  threadAgentStateLabel
} from '../threads/activity-thread-presentation'
import type { ActivityThreadGroup, AgentPaneThread } from '../threads/activity-thread-types'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'

export function EventTime({
  timestamp,
  compact = false,
  className
}: {
  timestamp: number
  compact?: boolean
  className?: string
}): React.JSX.Element {
  const intlLocale = useIntlLocale()
  // Memoized rows ignore unrelated writes; refresh this leaf from the visibility-gated 30s clock, matching WorktreeCardAgents.
  const now = useNow(30_000)
  const absolute = formatAbsoluteDate(timestamp, intlLocale)
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          className={cn(
            'rounded text-muted-foreground hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none',
            compact ? 'px-0 py-0 text-2xs tabular-nums' : 'px-1 py-0.5 text-xs',
            className
          )}
          aria-label={absolute}
          onClick={(event) => event.stopPropagation()}
        >
          {compact
            ? formatUiShortTimeAgo(timestamp, intlLocale, now)
            : formatRelativeTime(timestamp, now, intlLocale)}
        </button>
      </TooltipTrigger>
      <TooltipContent side="right" sideOffset={6}>
        {absolute}
      </TooltipContent>
    </Tooltip>
  )
}

export function ThreadAgentStateIndicator({
  thread
}: {
  thread: AgentPaneThread
}): React.JSX.Element {
  const t = useTranslate()
  const state = activityThreadStatusId(thread)
  const label = threadAgentStateLabel(thread, t)
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="inline-flex size-4 shrink-0 items-center justify-center">
          <AgentStateDot state={state} size="md" title={null} unread={thread.unread} />
        </span>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

export function ActivityStatusGroupHeader({
  group,
  collapsed = false,
  onToggle,
  className
}: {
  group: ActivityThreadGroup
  collapsed?: boolean
  onToggle?: () => void
  className?: string
}): React.JSX.Element {
  const isInteractive = Boolean(onToggle)
  return (
    <div
      role={isInteractive ? 'button' : undefined}
      tabIndex={isInteractive ? 0 : undefined}
      aria-expanded={isInteractive ? !collapsed : undefined}
      onClick={onToggle}
      onKeyDown={
        isInteractive
          ? (event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault()
                onToggle?.()
              }
            }
          : undefined
      }
      className={cn(
        'group flex h-7 select-none items-center gap-1.5 rounded-md px-1.5 py-1 text-muted-foreground transition-colors',
        isInteractive && 'cursor-pointer hover:bg-accent/60 hover:text-foreground',
        className
      )}
      style={{
        marginLeft:
          Math.min(group.ancestorKeys?.length ?? 0, MAX_PROJECT_GROUP_HEADER_DEPTH) *
          PROJECT_GROUP_HEADER_INDENT
      }}
    >
      {group.state ? (
        <span className="inline-flex size-4 shrink-0 items-center justify-center">
          <AgentStateDot state={group.state} size="sm" />
        </span>
      ) : null}
      <span className="min-w-0 flex-1 truncate text-[11px] font-semibold uppercase tracking-[0.05em] text-foreground/80 transition-colors group-hover:text-foreground">
        {group.label}
      </span>
      <span className="rounded-full border border-border/80 bg-muted/80 px-1.5 py-0.5 text-[10px] font-semibold tabular-nums leading-none text-foreground/80 shadow-xs">
        {group.threads.length + (group.nestedThreadCount ?? 0)}
      </span>
      <ChevronDown
        className={cn(
          'size-3 shrink-0 text-muted-foreground transition-transform duration-150 group-hover:text-foreground',
          collapsed && '-rotate-90'
        )}
      />
    </div>
  )
}
