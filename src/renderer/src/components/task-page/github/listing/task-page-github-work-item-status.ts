import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import {
  getClosedIssueReason,
  type GitHubWorkItem
} from '../../../../../../shared/github/work-items/work-item-types'
import type { GitHubIssueCloseReason } from '../../../../../../shared/work-items/issue-mutation-types'

export type GitHubWorkItemStatusItem = Pick<GitHubWorkItem, 'type' | 'state' | 'stateReason'>

const MERGED_TONE = 'border-purple-500/30 bg-purple-500/10 text-purple-700 dark:text-purple-300'
const NEUTRAL_TONE = 'border-slate-500/30 bg-slate-500/10 text-slate-600 dark:text-slate-300'

const CLOSED_ISSUE_STATUS: Record<
  GitHubIssueCloseReason,
  { label: (t: Translate) => string; tone: string }
> = {
  completed: {
    label: (t) => t('auto.components.TaskPage.issueStateCompleted', 'Completed'),
    tone: MERGED_TONE
  },
  not_planned: {
    label: (t) => t('auto.components.TaskPage.issueStateNotPlanned', 'Not planned'),
    tone: NEUTRAL_TONE
  },
  duplicate: {
    label: (t) => t('auto.components.TaskPage.issueStateDuplicate', 'Duplicate'),
    tone: NEUTRAL_TONE
  }
}

export function getTaskPageGitHubWorkItemStateLabel(
  item: GitHubWorkItemStatusItem,
  t: Translate = translate
): string {
  if (item.type === 'pr') {
    if (item.state === 'merged') {
      return t('auto.components.github.pr.merge.state.83ecdbb4a6', 'Merged')
    }
    if (item.state === 'draft') {
      return t('auto.components.TaskPage.054bf695cc', 'Draft')
    }
  }
  if (item.state === 'closed') {
    const reason = getClosedIssueReason(item)
    return reason
      ? CLOSED_ISSUE_STATUS[reason].label(t)
      : t('auto.components.TaskPage.d09bf34db7', 'Closed')
  }
  return t('auto.components.TaskPage.606a85c774', 'Open')
}

// Match merge/check pill tones across themes; draft remains neutral because it is not actionable.
export function getTaskPageGitHubWorkItemStateTone(item: GitHubWorkItemStatusItem): string {
  if (item.type === 'pr') {
    if (item.state === 'merged') {
      return MERGED_TONE
    }
    if (item.state === 'draft') {
      return 'border-border/60 bg-muted-foreground/70 text-background dark:bg-muted-foreground/60 dark:text-foreground'
    }
    if (item.state === 'closed') {
      return 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-200'
    }
    return 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-200'
  }

  if (item.state === 'closed') {
    const reason = getClosedIssueReason(item)
    return reason
      ? CLOSED_ISSUE_STATUS[reason].tone
      : 'border-rose-500/30 bg-rose-500/10 text-rose-600 dark:text-rose-300'
  }
  return 'border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-300'
}

export function isTaskPageGitHubDraftPR(item: GitHubWorkItemStatusItem): boolean {
  return item.type === 'pr' && item.state === 'draft'
}

export function getTaskPageGitHubPRIconTone(item: GitHubWorkItemStatusItem): string {
  if (item.type !== 'pr') {
    return 'text-muted-foreground'
  }

  switch (item.state) {
    case 'draft':
      return 'text-muted-foreground'
    case 'open':
      return 'text-emerald-600 dark:text-emerald-400'
    case 'merged':
      return 'text-purple-600 dark:text-purple-300'
    case 'closed':
      return 'text-rose-600 dark:text-rose-300'
  }
}
