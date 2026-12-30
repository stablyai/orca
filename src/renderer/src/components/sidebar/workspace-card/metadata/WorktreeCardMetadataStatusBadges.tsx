import { getProviderChecksOutcome } from '../../../../../../shared/source-control/checks/provider-check-summary'
import React from 'react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { getReviewChecksTone } from '@/components/github/review-state-presentation'
import { AlertTriangle, CircleCheck, CircleX, Clock } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { checksLabel, pendingActionLabel } from '../review/workspace-review-check-label'
import type { WorktreeCardPrDisplay } from '@/lib/workspace/references/worktree-card-pr-display'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'

export function reviewStateLabel(
  state: WorktreeCardPrDisplay['state'],
  label: 'MR' | 'PR',
  t: Translate = translate
): string {
  if (state === 'merged') {
    return t('auto.components.sidebar.WorktreeCardMetadataStatusBadges.f394b3e86e', 'State: Merged')
  }
  if (state === 'closed') {
    return t('auto.components.sidebar.WorktreeCardMetadataStatusBadges.e888362def', 'State: Closed')
  }
  if (state === 'draft') {
    return t(
      'auto.components.sidebar.WorktreeCardMetadataStatusBadges.2931b42b09',
      'State: Draft {{value0}}',
      { value0: label }
    )
  }
  if (state === 'open') {
    return t('auto.components.sidebar.WorktreeCardMetadataStatusBadges.fe188062a1', 'State: Open')
  }
  return t('workspace.links.checksUnknown', 'Unknown')
}

export function ReviewChecksIndicator({
  status: coarseStatus,
  checksSummary
}: {
  checksSummary?: WorktreeCardPrDisplay['checksSummary']
  status: WorktreeCardPrDisplay['status']
}): React.JSX.Element | null {
  const t = useTranslate()
  const status = coarseStatus ? getProviderChecksOutcome(checksSummary, coarseStatus) : undefined
  if (!status || status === 'neutral') {
    return null
  }
  const action = pendingActionLabel(status, checksSummary, t)
  const label = t(
    'auto.components.sidebar.WorktreeCardMetadataStatusBadges.checksStatus',
    'Checks: {{status}}',
    {
      status: action ?? checksLabel(status, t)
    }
  )
  const Icon =
    status === 'success'
      ? CircleCheck
      : status === 'failure' || status === 'cancelled'
        ? CircleX
        : action
          ? AlertTriangle
          : Clock
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          tabIndex={0}
          aria-label={label}
          className={cn(
            'inline-flex shrink-0 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring',
            getReviewChecksTone(status)
          )}
        >
          <Icon className="size-2.5" aria-hidden />
        </span>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
