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
  cancelled: 'text-muted-foreground opacity-60 forced-colors:opacity-100',
  skipped: 'text-muted-foreground/60',
  neutral: 'text-muted-foreground',
  timed_out: 'text-destructive',
  action_required: 'text-status-warning-text',
  stale: 'text-muted-foreground'
}

export function prStateColor(state: PRInfo['state'], inMergeQueue?: boolean): string {
  switch (state) {
    case 'merged':
      return 'bg-purple-500/15 text-purple-600 border-purple-500/20 dark:text-purple-500'
    case 'closed':
      return 'bg-destructive/10 text-destructive border-destructive/20'
    case 'draft':
      return 'bg-muted text-muted-foreground/70 border-border'
    case 'open':
      return inMergeQueue
        ? 'bg-amber-500/15 text-amber-700 border-amber-500/25 dark:text-amber-400'
        : 'bg-emerald-500/15 text-emerald-700 border-emerald-500/20 dark:text-emerald-500'
  }
}
