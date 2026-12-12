import type {
  GitHubPRMergeMethod,
  PRInfo
} from '../../../../../src/shared/github/pull-requests/pull-request-types'
import {
  resolveGitLabMRMergeState,
  type GitLabMRMergeStateKind
} from '../../../../../src/shared/gitlab/gitlab-mr-merge-state'
import type { Translate } from '../../../i18n/mobile-i18n'
import type { PrMergePresentation } from './actions/pr-actions-state'

function gitlabMergeStateCopy(
  kind: GitLabMRMergeStateKind,
  t: Translate
): { label: string; hint: string } {
  switch (kind) {
    case 'merged':
      return {
        label: t('pullRequest.prActionsState.mergedLabel', 'Merged'),
        hint: t('pullRequest.gitlabMergeState.mergedHint', 'This merge request is already merged')
      }
    case 'closed':
      return {
        label: t('pullRequest.prActionsState.closedLabel', 'Closed'),
        hint: t('pullRequest.gitlabMergeState.closedHint', 'This merge request is closed')
      }
    case 'draft':
      return {
        label: t('pullRequest.prActionsState.draftLabel', 'Draft'),
        hint: t('pullRequest.gitlabMergeState.draftHint', 'This merge request is still a draft')
      }
    case 'conflicts':
      return {
        label: t('pullRequest.prActionsState.conflictsLabel', 'Conflicts'),
        hint: t('pullRequest.gitlabMergeState.conflictsHint', 'GitLab reports merge conflicts')
      }
    case 'approval_required':
      return {
        label: t('pullRequest.prActionsState.reviewRequiredLabel', 'Approval required'),
        hint: t(
          'pullRequest.gitlabMergeState.approvalRequiredHint',
          'GitLab requires approval before this MR can merge'
        )
      }
    case 'changes_requested':
      return {
        label: t('pullRequest.prActionsState.changesRequestedLabel', 'Changes requested'),
        hint: t(
          'pullRequest.gitlabMergeState.changesRequestedHint',
          'A reviewer requested changes on this merge request'
        )
      }
    case 'unresolved_threads':
      return {
        label: t('pullRequest.gitlabMergeState.unresolvedThreadsLabel', 'Unresolved threads'),
        hint: t(
          'pullRequest.gitlabMergeState.unresolvedThreadsHint',
          'GitLab requires unresolved discussions to be resolved before merge'
        )
      }
    case 'checks_must_pass':
      return {
        label: t('pullRequest.gitlabMergeState.checksMustPassLabel', 'Checks must pass'),
        hint: t(
          'pullRequest.gitlabMergeState.checksMustPassHint',
          'GitLab requires the pipeline to succeed before this MR can merge'
        )
      }
    case 'checks_running':
      return {
        label: t('pullRequest.prActionsState.mergeableChecksPendingLabel', 'Checks pending'),
        hint: t('pullRequest.gitlabMergeState.checksRunningHint', 'The pipeline is still running')
      }
    case 'behind':
      return {
        label: t('pullRequest.prActionsState.behindLabel', 'Behind'),
        hint: t('pullRequest.prActionsState.behindHint', 'Update the branch before merging')
      }
    case 'checking':
      return {
        label: t('pullRequest.prActionsState.checkingLabel', 'Checking'),
        hint: t(
          'pullRequest.gitlabMergeState.checkingHint',
          'GitLab is still computing this merge request status'
        )
      }
    case 'blocked':
      return {
        label: t('pullRequest.prActionsState.blockedLabel', 'Blocked'),
        hint: t(
          'pullRequest.gitlabMergeState.blockedHint',
          'GitLab reports this merge request is blocked'
        )
      }
    case 'unreported_checks_failed':
      return {
        label: t('pullRequest.prActionsState.mergeableChecksFailedLabel', 'Checks failed'),
        hint: t(
          'pullRequest.gitlabMergeState.unreportedHint',
          'GitLab has not reported a final merge status'
        )
      }
    case 'unreported':
      return {
        label: t('pullRequest.prActionsState.checkingLabel', 'Checking'),
        hint: t(
          'pullRequest.gitlabMergeState.unreportedHint',
          'GitLab has not reported a final merge status'
        )
      }
    case 'mergeable_checks_failed':
      return {
        label: t('pullRequest.prActionsState.mergeableChecksFailedLabel', 'Checks failed'),
        hint: t(
          'pullRequest.gitlabMergeState.mergeableChecksFailedHint',
          'GitLab says this MR can merge, but some pipeline jobs failed'
        )
      }
    case 'mergeable_checks_pending':
      return {
        label: t('pullRequest.prActionsState.mergeableChecksPendingLabel', 'Checks pending'),
        hint: t(
          'pullRequest.gitlabMergeState.mergeableChecksPendingHint',
          'GitLab says this MR can merge, but the pipeline is still pending'
        )
      }
    case 'mergeable':
      return {
        label: t('pullRequest.prActionsState.mergeableLabel', 'Able to merge'),
        hint: t('pullRequest.gitlabMergeState.mergeableHint', 'GitLab says this MR can merge')
      }
  }
}

export function presentGitLabMerge(
  pr: PRInfo,
  defaultMethod: GitHubPRMergeMethod,
  t: Translate
): PrMergePresentation {
  const decision = resolveGitLabMRMergeState({
    state: pr.state,
    status: pr.checksStatus,
    mergeable: pr.mergeable,
    mergeStateStatus: pr.mergeStateStatus
  })
  const copy = gitlabMergeStateCopy(decision.kind, t)
  const methodLabel =
    defaultMethod === 'squash'
      ? t('pullRequest.prActionsState.methodSquash', 'Squash and merge')
      : defaultMethod === 'rebase'
        ? t('pullRequest.prActionsState.methodRebase', 'Rebase and merge')
        : t('pullRequest.prActionsState.methodMerge', 'Create merge commit')
  const showHint =
    !decision.directMergeAvailable ||
    decision.kind === 'mergeable_checks_failed' ||
    decision.kind === 'mergeable_checks_pending'
  return {
    enabled: decision.directMergeAvailable,
    label: decision.directMergeAvailable ? methodLabel : copy.label,
    hint: showHint ? copy.hint : null,
    confirmMessage: t(
      'pullRequest.gitlabMergeState.mergeConfirmMessage',
      'This will merge !{{number}} into its base branch.',
      { number: pr.number }
    ),
    showAutoMerge: false
  }
}
