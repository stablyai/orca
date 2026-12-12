import { projectRowType } from '../item-detail/mobile-tasks-item-mapping'
import type {
  HostedReviewMergeMethod,
  PendingHostedMerge,
  PendingHostedStateChange,
  PendingProjectGitHubMerge,
  TaskItem
} from '../mobile-tasks-project-workspace-types'
import type {
  GitHubAssignableUser,
  GitHubPRReviewSummary,
  GitHubPRReviewerRow,
  GitHubWorkItem
} from '../mobile-tasks-provider-detail-types'
import { GITHUB_PR_MERGE_METHOD_I18N_KEYS } from '../../../../src/shared/github/pull-requests/merge/pull-request-merge-methods'
import { translate, type Translate } from '../../i18n/mobile-i18n'

export function getLinearPriorityLabel(t: Translate, priority: number): string {
  switch (priority) {
    case 0:
      return t('tasks.itemFieldEditors.none', 'None')
    case 1:
      return t('tasks.hostedReview.priorityUrgent', 'Urgent')
    case 2:
      return t('chat.sessionOptionCopy.high', 'High')
    case 3:
      return t('chat.sessionOptionCopy.medium', 'Medium')
    case 4:
      return t('chat.sessionOptionCopy.low', 'Low')
    default:
      return `P${priority}`
  }
}

export function getLinearPriorityRank(priority: number): number {
  return priority === 0 ? 5 : priority
}

export function formatGitHubReviewState(
  state: string | null | undefined,
  t: Translate = translate
): string {
  switch (state) {
    case 'APPROVED':
      return t('pullRequest.reviewersSection.approved', 'Approved')
    case 'CHANGES_REQUESTED':
      return t('pullRequest.reviewersSection.changesRequested', 'Changes requested')
    case 'COMMENTED':
      return t('pullRequest.reviewersSection.commented', 'Commented')
    case 'DISMISSED':
      return t('pullRequest.reviewersSection.dismissed', 'Dismissed')
    case 'PENDING':
      return t('pullRequest.reviewersSection.pending', 'Pending')
    default:
      return t('pullRequest.reviewersSection.reviewed', 'Reviewed')
  }
}

export function getGitHubReviewerRows(
  item: {
    reviewRequests?: GitHubAssignableUser[]
    latestReviews?: GitHubPRReviewSummary[]
  },
  t: Translate = translate
): GitHubPRReviewerRow[] {
  const byLogin = new Map<string, GitHubPRReviewerRow>()
  for (const user of item.reviewRequests ?? []) {
    const login = user.login.trim()
    if (!login) {
      continue
    }
    byLogin.set(login.toLowerCase(), {
      login,
      name: user.name,
      avatarUrl: user.avatarUrl,
      stateLabel: t('pullRequest.reviewersSection.requested', 'Requested')
    })
  }
  for (const review of item.latestReviews ?? []) {
    const login = review.login.trim()
    const key = login.toLowerCase()
    if (!login || byLogin.has(key)) {
      continue
    }
    byLogin.set(key, {
      login,
      name: null,
      avatarUrl: review.avatarUrl,
      stateLabel: formatGitHubReviewState(review.state, t)
    })
  }
  return Array.from(byLogin.values())
}

export function getGitHubReviewSummary(
  item: {
    reviewDecision?: string | null
    reviewRequests?: GitHubAssignableUser[]
    latestReviews?: GitHubPRReviewSummary[]
  },
  t: Translate = translate
): string {
  if (item.reviewDecision === 'APPROVED') {
    return t('pullRequest.reviewersSection.approved', 'Approved')
  }
  if (item.reviewDecision === 'CHANGES_REQUESTED') {
    return t('pullRequest.reviewersSection.changesRequested', 'Changes requested')
  }
  const rows = getGitHubReviewerRows(item, t)
  if (rows.length === 0) {
    return t('tasks.hostedReview.noReviewers', 'No reviewers')
  }
  if (rows.length === 1) {
    return `${rows[0]!.login} - ${rows[0]!.stateLabel}`
  }
  return `${rows[0]!.login} +${rows.length - 1}`
}

export function formatGitHubPRDelta(item: GitHubWorkItem, t: Translate = translate): string | null {
  const parts: string[] = []
  if (typeof item.additions === 'number') {
    parts.push(`+${item.additions}`)
  }
  if (typeof item.deletions === 'number') {
    parts.push(`-${item.deletions}`)
  }
  if (typeof item.changedFiles === 'number') {
    parts.push(
      t('sourceControl.commitDetail.files', '{{count}} files', {
        count: item.changedFiles,
        defaultValue_one: '{{count}} file'
      })
    )
  }
  return parts.length > 0 ? parts.join(' ') : null
}

export function hostedBranchSummary(
  item: TaskItem,
  t: Translate = translate
): { head: string; base: string } | null {
  if (
    (item.provider === 'github' && item.source.type === 'pr') ||
    (item.provider === 'gitlab' && item.source.type === 'mr')
  ) {
    return {
      head: item.source.branchName?.trim() || t('tasks.hostedReview.unknownHead', 'unknown head'),
      base: item.source.baseRefName?.trim() || t('tasks.hostedReview.base', 'base')
    }
  }
  return null
}

export function getHostedReviewMergeMethodLabel(
  t: Translate,
  method: HostedReviewMergeMethod
): string {
  return t(
    GITHUB_PR_MERGE_METHOD_I18N_KEYS[method],
    method === 'squash'
      ? 'Squash and merge'
      : method === 'rebase'
        ? 'Rebase and merge'
        : 'Create merge commit'
  )
}

function mergeConfirmMessage(
  t: Translate,
  provider: 'github' | 'gitlab',
  method: HostedReviewMergeMethod,
  number: number | null
): string {
  if (provider === 'gitlab') {
    if (method === 'squash') {
      return t(
        'tasks.hostedMerge.confirmGitLabSquash',
        'Squash and merge merge request #{{number}}?',
        { number }
      )
    }
    if (method === 'rebase') {
      return t(
        'tasks.hostedMerge.confirmGitLabRebase',
        'Rebase and merge merge request #{{number}}?',
        { number }
      )
    }
    return t('tasks.hostedMerge.confirmGitLabMerge', 'Merge merge request #{{number}}?', {
      number
    })
  }
  if (method === 'squash') {
    return t('tasks.hostedMerge.confirmGitHubSquash', 'Squash and merge PR #{{number}}?', {
      number
    })
  }
  if (method === 'rebase') {
    return t('tasks.hostedMerge.confirmGitHubRebase', 'Rebase and merge PR #{{number}}?', {
      number
    })
  }
  return t('tasks.hostedMerge.confirmGitHubMerge', 'Merge PR #{{number}}?', { number })
}

export function getHostedMergeConfirmMessage(t: Translate, pending: PendingHostedMerge): string {
  return mergeConfirmMessage(t, pending.item.provider, pending.method, pending.item.source.number)
}

export function getProjectGitHubMergeConfirmMessage(
  t: Translate,
  pending: PendingProjectGitHubMerge
): string {
  return mergeConfirmMessage(t, 'github', pending.method, pending.row.content.number)
}

type HostedStateChangeKind = 'pr' | 'mr' | 'issue'

function hostedStateChangeKind(pending: PendingHostedStateChange): {
  kind: HostedStateChangeKind
  number: number | null
} {
  if (pending.source === 'project') {
    return {
      kind: projectRowType(pending.row) === 'pr' ? 'pr' : 'issue',
      number: pending.row.content.number
    }
  }
  const kind: HostedStateChangeKind =
    pending.item.provider === 'gitlab'
      ? pending.item.source.type === 'mr'
        ? 'mr'
        : 'issue'
      : pending.item.source.type === 'pr'
        ? 'pr'
        : 'issue'
  return { kind, number: pending.item.source.number }
}

const HOSTED_STATE_CONFIRM_COPY = {
  pr: {
    closed: {
      title: (t: Translate) => t('tasks.hostedReview.closePullRequestTitle', 'Close Pull Request'),
      message: (t: Translate, number: number | null) =>
        t('tasks.hostedReview.closePrConfirm', 'Close PR #{{number}}?', { number }),
      label: (t: Translate) => t('tasks.hostedReview.closePrLabel', 'Close PR')
    },
    open: {
      title: (t: Translate) =>
        t('tasks.hostedReview.reopenPullRequestTitle', 'Reopen Pull Request'),
      message: (t: Translate, number: number | null) =>
        t('tasks.hostedReview.reopenPrConfirm', 'Reopen PR #{{number}}?', { number }),
      label: (t: Translate) => t('tasks.hostedReview.reopenPrLabel', 'Reopen PR')
    }
  },
  mr: {
    closed: {
      title: (t: Translate) =>
        t('tasks.hostedReview.closeMergeRequestTitle', 'Close Merge Request'),
      message: (t: Translate, number: number | null) =>
        t('tasks.hostedReview.closeMrConfirm', 'Close MR #{{number}}?', { number }),
      label: (t: Translate) => t('tasks.hostedReview.closeMrLabel', 'Close MR')
    },
    open: {
      title: (t: Translate) =>
        t('tasks.hostedReview.reopenMergeRequestTitle', 'Reopen Merge Request'),
      message: (t: Translate, number: number | null) =>
        t('tasks.hostedReview.reopenMrConfirm', 'Reopen MR #{{number}}?', { number }),
      label: (t: Translate) => t('tasks.hostedReview.reopenMrLabel', 'Reopen MR')
    }
  },
  issue: {
    closed: {
      title: (t: Translate) => t('tasks.hostedReview.closeIssueTitle', 'Close Issue'),
      message: (t: Translate, number: number | null) =>
        t('tasks.hostedReview.closeIssueConfirm', 'Close Issue #{{number}}?', { number }),
      label: (t: Translate) => t('tasks.hostedReview.closeIssueTitle', 'Close Issue')
    },
    open: {
      title: (t: Translate) => t('tasks.hostedReview.reopenIssueTitle', 'Reopen Issue'),
      message: (t: Translate, number: number | null) =>
        t('tasks.hostedReview.reopenIssueConfirm', 'Reopen Issue #{{number}}?', { number }),
      label: (t: Translate) => t('tasks.hostedReview.reopenIssueTitle', 'Reopen Issue')
    }
  }
} as const

function hostedStateConfirmCopy(pending: PendingHostedStateChange) {
  // GitLab reopens with 'opened'; every state except 'closed' is a reopen.
  return HOSTED_STATE_CONFIRM_COPY[hostedStateChangeKind(pending).kind][
    pending.nextState === 'closed' ? 'closed' : 'open'
  ]
}

export function getHostedStateConfirmTitle(
  pending: PendingHostedStateChange,
  t: Translate = translate
): string {
  return hostedStateConfirmCopy(pending).title(t)
}

export function getHostedStateConfirmMessage(
  pending: PendingHostedStateChange,
  t: Translate = translate
): string {
  return hostedStateConfirmCopy(pending).message(t, hostedStateChangeKind(pending).number)
}

export function getHostedStateConfirmLabel(
  pending: PendingHostedStateChange,
  t: Translate = translate
): string {
  return hostedStateConfirmCopy(pending).label(t)
}
