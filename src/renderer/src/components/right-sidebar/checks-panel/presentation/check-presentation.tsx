import React from 'react'
import { getCheckConclusion } from '@/components/github/pr-check-counts'
import {
  AlertTriangle,
  CircleCheck,
  CircleX,
  LoaderCircle,
  CircleDashed,
  CircleMinus,
  GitPullRequest
} from 'lucide-react'
import type { PRInfo } from '../../../../../../shared/github/pull-requests/pull-request-types'
import type { PRCheckDetail } from '../../../../../../shared/github/checks/check-types'

export const PullRequestIcon = GitPullRequest

export function checkPresentationKey(check: PRCheckDetail): string {
  return check.gitlabAllowedFailure === true && check.conclusion === 'neutral'
    ? 'gitlabAllowedFailure'
    : getCheckConclusion(check)
}

export const CHECK_ICON: Record<string, React.ComponentType<{ className?: string }>> = {
  gitlabAllowedFailure: AlertTriangle,
  success: CircleCheck,
  failure: CircleX,
  pending: LoaderCircle,
  cancelled: CircleX,
  skipped: CircleMinus,
  neutral: CircleDashed,
  timed_out: CircleX,
  action_required: AlertTriangle,
  stale: CircleDashed
}

export const CHECK_COLOR: Record<string, string> = {
  gitlabAllowedFailure: 'text-status-warning-text',
  success: 'text-status-success',
  failure: 'text-destructive',
  pending: 'text-status-warning-text',
  cancelled: 'text-muted-foreground/60',
  skipped: 'text-muted-foreground/60',
  neutral: 'text-muted-foreground',
  timed_out: 'text-destructive',
  action_required: 'text-status-warning-text',
  stale: 'text-muted-foreground'
}

export function prStateColor(state: PRInfo['state']): string {
  switch (state) {
    case 'merged':
      // GitHub's merged purple already lives on --callout-important; no status token covers it.
      return 'bg-callout-important/15 text-callout-important border-callout-important/20'
    case 'closed':
      return 'bg-destructive/10 text-destructive border-destructive/20'
    case 'draft':
      return 'bg-muted text-muted-foreground/70 border-border'
    case 'open':
      return 'bg-status-success-background text-status-success border-status-success-border'
  }
}
