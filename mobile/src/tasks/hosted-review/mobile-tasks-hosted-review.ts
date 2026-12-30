import {
  hostedStateActionLabel,
  type HostedItemKind
} from '../item-detail/mobile-tasks-item-comments'
import { projectRowType } from '../item-detail/mobile-tasks-item-mapping'
import type {
  HostedReviewMergeMethod,
  PendingHostedMerge,
  PendingHostedStateChange,
  PendingProjectGitHubMerge
} from '../mobile-tasks-project-workspace-types'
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

export function getMergeWaitsHint(t: Translate): string {
  return t('tasks.hostedReview.detailsNotLoaded', "Details haven't loaded yet.")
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

function hostedStateChangeKind(pending: PendingHostedStateChange): {
  kind: HostedItemKind
  number: number | null
} {
  if (pending.source === 'project') {
    return {
      kind: projectRowType(pending.row) === 'pr' ? 'pr' : 'issue',
      number: pending.row.content.number
    }
  }
  const kind: HostedItemKind =
    pending.item.provider === 'gitlab'
      ? pending.item.source.type === 'mr'
        ? 'mr'
        : 'issue'
      : pending.item.source.type === 'pr'
        ? 'pr'
        : 'issue'
  return { kind, number: pending.item.source.number }
}

export function getHostedStateConfirmTitle(
  pending: PendingHostedStateChange,
  t: Translate = translate
): string {
  const { kind, number } = hostedStateChangeKind(pending)
  const item = `${kind === 'mr' ? '!' : '#'}${number ?? ''}`
  return pending.nextState === 'closed'
    ? t('tasks.hostedReview.closeConfirm', 'Close {{item}}?', { item })
    : t('tasks.hostedReview.reopenConfirm', 'Reopen {{item}}?', { item })
}

export function getHostedStateConfirmLabel(
  pending: PendingHostedStateChange,
  t: Translate = translate
): string {
  // GitLab reopens with 'opened'; every state except 'closed' is a reopen.
  return hostedStateActionLabel(
    hostedStateChangeKind(pending).kind,
    pending.nextState === 'closed',
    t
  )
}
