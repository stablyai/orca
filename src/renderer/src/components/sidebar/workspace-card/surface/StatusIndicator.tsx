import React from 'react'
import { Activity, Shield } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { AgentQuestionIcon } from '@/components/agent/status/AgentQuestionIcon'
import { AgentStateDot, agentApprovalLabel } from '@/components/agent/status/AgentStateDot'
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
  approval?: boolean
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
const STATUS_GLYPH_INK: Partial<Record<Status, 'question' | 'activity' | 'small'>> = {
  monitoring: 'activity',
  permission: 'question',
  unconfirmed: 'question',
  failed: 'small',
  interrupted: 'small'
}

const StatusIndicator = React.memo(function StatusIndicator({
  status,
  className,
  showTooltip = true,
  approval = false,
  tooltipSide,
  ...rest
}: StatusIndicatorProps) {
  const t = useTranslate()
  const tooltipLabel =
    showTooltip && AGENT_STATUS_TOOLTIP_STATUSES.has(status)
      ? status === 'permission' && approval
        ? agentApprovalLabel(t)
        : getWorktreeStatusLabel(status)
      : null
  const glyphInk = STATUS_GLYPH_INK[status]
  let indicator: React.JSX.Element

  if (status === 'working') {
    indicator = (
      <span
        className={cn('inline-flex h-3 w-3 shrink-0 items-center justify-center', className)}
        data-status-glyph-ink={glyphInk}
        {...rest}
      >
        <AgentWorkingSpinner size={8} />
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
        <span className="block size-1.5 rounded-full bg-red-500" />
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
        {approval ? (
          <Shield className="size-3 text-agent-question" aria-hidden="true" />
        ) : (
          <AgentQuestionIcon className="size-3" />
        )}
      </span>
    )
  } else {
    indicator = (
      <span
        className={cn('inline-flex h-3 w-3 shrink-0 items-center justify-center', className)}
        data-status-glyph-ink={glyphInk}
        {...rest}
      >
        <span
          className={cn(
            'block size-2 rounded-full',
            status === 'done' || status === 'active'
              ? // Quiet active terminals share the completed-session dot.
                'bg-emerald-500'
              : 'bg-neutral-500/40'
          )}
        />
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
