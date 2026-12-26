import React from 'react'
import { AlertCircle } from 'lucide-react'
import { AgentQuestionIcon } from '@/components/agent/status/AgentQuestionIcon'
import { AgentWorkingSpinner } from '@/components/agent/status/AgentWorkingSpinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { LineageChildRef } from '#shared/sidebar-list/row-types'
import { useHostScopedWorktreeActivityStatuses } from '@/components/sidebar/workspace-card/activity/use-worktree-activity-statuses'

/** How many workspaces hidden by a collapsed project group need the user, failed or are working. */
export function CollapsedGroupAgentStatus({
  worktreeRefs
}: {
  worktreeRefs: readonly LineageChildRef[]
}): React.JSX.Element | null {
  const t = useTranslate()
  let needsYou = 0
  let failed = 0
  let working = 0
  for (const status of useHostScopedWorktreeActivityStatuses(worktreeRefs).values()) {
    if (status === 'permission') {
      needsYou += 1
    } else if (status === 'failed') {
      failed += 1
    } else if (status === 'working' || status === 'monitoring') {
      working += 1
    }
  }
  const parts = [
    {
      kind: 'needs-you',
      count: needsYou,
      label: t('sidebar.windowMarker.aggregateNeedsYou', '{{count}} needs you', {
        count: needsYou
      }),
      className: 'text-agent-question-text',
      icon: <AgentQuestionIcon className="size-3 shrink-0" />
    },
    {
      kind: 'failed',
      count: failed,
      label: t('sidebar.windowMarker.aggregateFailed', '{{count}} failed', { count: failed }),
      className: 'text-destructive',
      icon: <AlertCircle className="size-3 shrink-0" aria-hidden="true" />
    },
    {
      kind: 'working',
      count: working,
      label: t('sidebar.windowMarker.aggregateWorking', '{{count}} working', { count: working }),
      className: 'text-agent-working-text',
      icon: <AgentWorkingSpinner size={10} />
    }
  ].filter((part) => part.count > 0)
  if (parts.length === 0) {
    return null
  }
  const summary = parts.map((part) => part.label).join(' · ')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          role="img"
          aria-label={summary}
          className="inline-flex shrink-0 items-center gap-1.5 text-3xs font-medium leading-none tabular-nums"
        >
          {parts.map((part) => (
            <span
              key={part.kind}
              className={cn('inline-flex items-center gap-0.5', part.className)}
              data-collapsed-group-status={part.kind}
            >
              {part.icon}
              {part.count}
            </span>
          ))}
        </span>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {summary}
      </TooltipContent>
    </Tooltip>
  )
}
