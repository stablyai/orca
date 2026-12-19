import React from 'react'
import {
  CircleCheck,
  CircleDot,
  CircleSlash,
  Copy,
  GitPullRequest,
  type LucideIcon
} from 'lucide-react'
import { cn } from '@/lib/class-names'
import { getStateLabel } from '@/components/github/work-item-state-presentation'
import {
  CLOSED_REVIEW_STATE_TONE,
  DRAFT_REVIEW_STATE_TONE,
  getReviewStateIcon,
  getReviewStateTone,
  MERGED_REVIEW_STATE_TONE,
  OPEN_REVIEW_STATE_TONE
} from '@/components/github/review-state-presentation'
import {
  getClosedIssueReason,
  type GitHubWorkItem
} from '../../../../shared/github/work-items/work-item-types'
import type { GitHubIssueCloseReason } from '../../../../shared/work-items/issue-mutation-types'
import { useTranslate } from '@/i18n/use-translate'

/** Surfaces may treat closed issues without a reason as destructive or neutral; PR and close-reason tones stay fixed. */
export type ClosedIssueTone = 'destructive' | 'neutral'

const CLOSED_ISSUE_BADGE: Record<GitHubIssueCloseReason, { icon: LucideIcon; tone: string }> = {
  completed: { icon: CircleCheck, tone: MERGED_REVIEW_STATE_TONE },
  not_planned: { icon: CircleSlash, tone: DRAFT_REVIEW_STATE_TONE },
  duplicate: { icon: Copy, tone: DRAFT_REVIEW_STATE_TONE }
}

export function getWorkItemStateTone(item: GitHubWorkItem, closedIssue: ClosedIssueTone): string {
  if (item.type === 'pr') {
    return getReviewStateTone(item.state)
  }
  if (item.state === 'closed') {
    const reason = getClosedIssueReason(item)
    if (reason) {
      return CLOSED_ISSUE_BADGE[reason].tone
    }
    return closedIssue === 'neutral'
      ? 'border-ring/50 bg-primary/10 text-foreground'
      : CLOSED_REVIEW_STATE_TONE
  }
  return OPEN_REVIEW_STATE_TONE
}

export function getWorkItemStateIcon(
  item: Pick<GitHubWorkItem, 'type' | 'state' | 'stateReason'>
): LucideIcon | null {
  if (item.type === 'pr') {
    return getReviewStateIcon(item.state) ?? GitPullRequest
  }
  if (item.state === 'closed') {
    const reason = getClosedIssueReason(item)
    return reason ? CLOSED_ISSUE_BADGE[reason].icon : null
  }
  return CircleDot
}

export function WorkItemStateBadge({
  item,
  className,
  closedIssue
}: {
  item: GitHubWorkItem
  className?: string
  closedIssue: ClosedIssueTone
}): React.JSX.Element {
  const t = useTranslate()
  const Icon = getWorkItemStateIcon(item)
  return (
    <span
      className={cn(
        'inline-flex h-5 items-center gap-1 rounded-full border px-2 text-2xs font-medium',
        getWorkItemStateTone(item, closedIssue),
        className
      )}
    >
      {Icon
        ? React.createElement(Icon, { className: 'size-3 shrink-0', 'aria-hidden': true })
        : null}
      {getStateLabel(item, t)}
    </span>
  )
}
