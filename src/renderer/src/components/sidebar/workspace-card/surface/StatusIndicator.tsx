import React from 'react'
import { Activity, CircleCheck, CircleX } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { AgentQuestionIcon } from '@/components/agent/status/AgentQuestionIcon'
import { AgentStateDot } from '@/components/agent/status/AgentStateDot'
import { AgentWorkingSpinner } from '@/components/agent/status/AgentWorkingSpinner'
import {
  StateIndicatorTooltip,
  type StateIndicatorTooltipSide
} from '@/components/agent/status/StateIndicatorTooltip'
import { getWorktreeStatusLabel } from '@/lib/workspace/activity/worktree-status'
import type { WorktreeStatus } from '../../../../../../shared/worktree/row-display/worktree-status-rollup'

export type Status = WorktreeStatus

type StatusIndicatorProps = Omit<React.ComponentProps<'span'>, 'title'> & {
  status: Status
  showTooltip?: boolean
  tooltipSide?: StateIndicatorTooltipSide
}

const AGENT_STATUS_TOOLTIP_STATUSES = new Set<Status>([
  'working',
  'monitoring',
  'permission',
  'failed',
  'interrupted',
  'unconfirmed',
  'done'
])

// Glyphs whose ink isn't the default 8px dot; lineage connectors keep a fixed gap from the ink.
const STATUS_GLYPH_INK: Partial<Record<Status, 'question' | 'activity' | 'small' | 'circle'>> = {
  monitoring: 'activity',
  permission: 'question',
  unconfirmed: 'question',
  failed: 'circle',
  done: 'circle',
  interrupted: 'small'
}

const StatusIndicator = React.memo(function StatusIndicator({
  status,
  className,
  showTooltip = true,
  tooltipSide,
  ...rest
}: StatusIndicatorProps) {
  const tooltipLabel =
    showTooltip && AGENT_STATUS_TOOLTIP_STATUSES.has(status) ? getWorktreeStatusLabel(status) : null
  const glyphInk = STATUS_GLYPH_INK[status]
  let indicator: React.JSX.Element

  if (status === 'working') {
    indicator = (
      <span
        className={cn('inline-flex h-3 w-3 shrink-0 items-center justify-center', className)}
        data-status-glyph-ink={glyphInk}
        {...rest}
      >
        <AgentWorkingSpinner className="size-2" />
      </span>
    )
  } else if (status === 'monitoring') {
    indicator = (
      <span
        className={cn('inline-flex h-3 w-3 shrink-0 items-center justify-center', className)}
        data-status-glyph-ink={glyphInk}
        {...rest}
      >
        <Activity className="size-3 text-agent-working-text" strokeWidth={2.4} aria-hidden="true" />
      </span>
    )
  } else if (status === 'failed') {
    indicator = (
      <span
        className={cn('inline-flex h-3 w-3 shrink-0 items-center justify-center', className)}
        data-status-glyph-ink={glyphInk}
        {...rest}
      >
        <CircleX className="size-3 text-destructive" aria-hidden="true" />
      </span>
    )
  } else if (status === 'interrupted') {
    // User-requested Stop is neutral rather than failure or completion.
    indicator = (
      <span
        className={cn('inline-flex h-3 w-3 shrink-0 items-center justify-center', className)}
        data-status-glyph-ink={glyphInk}
        {...rest}
      >
        <span className="block size-1.5 rounded-full bg-muted-foreground" />
      </span>
    )
  } else if (status === 'unconfirmed') {
    // Reuse the missing-evidence glyph/tone without nesting its tooltip.
    indicator = (
      <span
        className={cn('inline-flex h-3 w-3 shrink-0 items-center justify-center', className)}
        data-status-glyph-ink={glyphInk}
        {...rest}
      >
        <AgentStateDot state="unconfirmed" size="md" title={null} />
      </span>
    )
  } else if (status === 'permission') {
    indicator = (
      <span
        className={cn('inline-flex h-3 w-3 shrink-0 items-center justify-center', className)}
        data-status-glyph-ink={glyphInk}
        {...rest}
      >
        <AgentQuestionIcon className="size-3" />
      </span>
    )
  } else if (status === 'done') {
    indicator = (
      <span
        className={cn('inline-flex h-3 w-3 shrink-0 items-center justify-center', className)}
        data-status-glyph-ink={glyphInk}
        {...rest}
      >
        <CircleCheck className="size-3 text-status-success" aria-hidden="true" />
      </span>
    )
  } else {
    // A quiet terminal is not a result: grey, so only a finished agent shows the check.
    indicator = (
      <span
        className={cn('inline-flex h-3 w-3 shrink-0 items-center justify-center', className)}
        {...rest}
      >
        <span className="block size-2 rounded-full bg-muted-foreground/40" />
      </span>
    )
  }

  return (
    <StateIndicatorTooltip label={tooltipLabel} side={tooltipSide}>
      {indicator}
    </StateIndicatorTooltip>
  )
})

export default StatusIndicator
