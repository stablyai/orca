import type { PRInfo } from '../../../../../../src/shared/github/pull-requests/pull-request-types'
import type { GitHubWorkItemDetails } from '../../../../../../src/shared/github/work-items/work-item-types'
import type {
  GitLabAssignableUser,
  GitLabMRApprovalState
} from '../../../../../../src/shared/gitlab/gitlab-types'
import type { Translate } from '../../../../i18n/mobile-i18n'
import type { PrGateRow, PrGateTone } from './pr-tab-gates'

// Host deriveMergeable maps has_conflicts === true to CONFLICTING first, so non-conflicting MRs in these statuses are clean.
const GITLAB_CLEAN_CONFLICT_STATUSES = new Set([
  'mergeable',
  'not_approved',
  'requested_changes',
  'need_rebase'
])

export function isGitLabConflictsConfirmedClean(pr: PRInfo): boolean {
  return (
    pr.mergeable === 'MERGEABLE' ||
    GITLAB_CLEAN_CONFLICT_STATUSES.has((pr.mergeStateStatus ?? '').toLowerCase())
  )
}

export function buildPrConflictsGate(
  pr: PRInfo,
  detailsBaseRef: string | null,
  provider: 'github' | 'gitlab',
  t: Translate
): PrGateRow {
  const base = { key: 'conflicts', target: null } as const
  const baseRef = pr.conflictSummary?.baseRef ?? pr.baseRefName ?? detailsBaseRef
  if (
    pr.mergeable === 'CONFLICTING' ||
    pr.mergeStateStatus === 'DIRTY' ||
    pr.mergeStateStatus?.toLowerCase() === 'conflict'
  ) {
    const files = pr.conflictSummary?.files.length ?? 0
    return {
      ...base,
      tone: 'blocking',
      title: baseRef
        ? t('pullRequest.gates.conflictsWithBase', 'Conflicts with {{base}}', { base: baseRef })
        : t('pullRequest.gates.conflicts', 'Merge conflicts'),
      subtitle:
        files === 0
          ? null
          : files === 1
            ? t('pullRequest.gates.conflictFiles_one', '{{count}} file', { count: files })
            : t('pullRequest.gates.conflictFiles_other', '{{count}} files', { count: files })
    }
  }
  const confirmedClean =
    provider === 'gitlab'
      ? isGitLabConflictsConfirmedClean(pr)
      : pr.mergeable === 'MERGEABLE' ||
        ['CLEAN', 'UNSTABLE', 'HAS_HOOKS', 'BLOCKED', 'BEHIND'].includes(pr.mergeStateStatus ?? '')
  if (!confirmedClean) {
    return {
      ...base,
      tone: 'idle',
      title: t('pullRequest.gates.conflictsChecking', 'Checking for conflicts'),
      subtitle: null
    }
  }
  return {
    ...base,
    tone: 'passed',
    title: baseRef
      ? t('pullRequest.gates.noConflictsWithBase', 'No conflicts with {{base}}', { base: baseRef })
      : t('pullRequest.gates.noConflicts', 'No conflicts'),
    subtitle: null
  }
}

export function buildGitLabApprovalsGate(
  pr: PRInfo,
  approvalState: GitLabMRApprovalState | null,
  reviewers: GitLabAssignableUser[] | null,
  details: GitHubWorkItemDetails | null,
  detailsLoading: boolean,
  t: Translate
): PrGateRow {
  const base = { key: 'approvals', target: 'reviewers' } as const
  const mergeStatus = (pr.mergeStateStatus ?? '').toLowerCase()
  if (mergeStatus === 'requested_changes' || pr.reviewDecision === 'CHANGES_REQUESTED') {
    return {
      ...base,
      tone: 'blocking',
      title: t('pullRequest.gates.changesRequested', 'Changes requested'),
      subtitle: null
    }
  }
  const approved = (approvalState?.approvedBy ?? []).map((user) => user.username)
  const approvedSet = new Set(approved.map((u) => u.toLowerCase()))
  const requested = (reviewers ?? [])
    .map((user) => user.username)
    .filter((username) => !approvedSet.has(username.toLowerCase()))
  const approvalsLeft = approvalState?.approvalsLeft ?? null
  const needsApproval =
    mergeStatus === 'not_approved' ||
    (approvalsLeft !== null
      ? approvalsLeft > 0
      : (approvalState?.rules ?? []).some((r) => r.approvalsRequired > 0 && !r.approved)) ||
    pr.reviewDecision === 'REVIEW_REQUIRED'
  const parts: string[] = []
  if (approved.length > 0) {
    parts.push(
      t('pullRequest.gates.approvedBy', '{{logins}} approved', { logins: approved.join(', ') })
    )
  }
  if (requested.length > 0) {
    parts.push(
      t('pullRequest.gates.reviewRequestedFrom', '{{logins}} requested', {
        logins: requested.join(', ')
      })
    )
  } else if (needsApproval) {
    parts.push(t('pullRequest.gates.reviewRequired', 'Review required'))
  }
  const title =
    approved.length === 0
      ? t('pullRequest.gates.noApprovals', 'No approvals yet')
      : approved.length === 1
        ? t('pullRequest.gates.approvals_one', '{{count}} approval', { count: approved.length })
        : t('pullRequest.gates.approvals_other', '{{count}} approvals', { count: approved.length })
  const tone: PrGateTone =
    !details && detailsLoading
      ? 'loading'
      : needsApproval || requested.length > 0
        ? 'waiting'
        : approved.length > 0 ||
            (approvalsLeft === 0 && (approvalState?.approvalsRequired ?? 0) > 0)
          ? 'passed'
          : 'idle'
  return { ...base, tone, title, subtitle: parts.length > 0 ? parts.join(' · ') : null }
}
