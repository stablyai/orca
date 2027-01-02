import { LoaderCircle, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { GitLabMRApprovalState, GitLabWorkItemDetails } from '#shared/gitlab/gitlab-types'
import { dedupeGitLabUsers, gitLabUserKey } from './gitlab-item-dialog-parts'
import type { GitLabItemDialogState } from './use-gitlab-item-dialog-state'
import type { GitLabReviewActions } from './use-gitlab-review-actions'

function formatGitLabApprovalSummary(
  approvalState: GitLabMRApprovalState,
  t: Translate = translate
): string | null {
  const { approvalsLeft: count, approvalsRequired: required, approvedBy } = approvalState
  if (!count) {
    // 0 left also means nobody has to approve, and GitLab Free omits the counts, so look for an approver.
    return approvedBy.length > 0 || (count === 0 && required)
      ? t('auto.components.GitLabItemDialog.22511537d2', 'Approved')
      : null
  }
  if (typeof required === 'number') {
    return t(
      'auto.components.GitLabItemDialog.approvalsRemainingOfRequired',
      '{{count}} approvals remaining of {{required}} required',
      { count, required, defaultValue_one: '{{count}} approval remaining of {{required}} required' }
    )
  }
  return t('auto.components.GitLabItemDialog.approvalsRemaining', '{{count}} approvals remaining', {
    count,
    defaultValue_one: '{{count}} approval remaining'
  })
}

type Props = Pick<
  GitLabItemDialogState,
  | 'reviewerDraftId'
  | 'reviewerOptions'
  | 'reviewerOptionsLoading'
  | 'reviewerUpdating'
  | 'setReviewerDraftId'
> &
  Pick<GitLabReviewActions, 'handleChangeReviewer' | 'loadGitLabReviewerOptions'> & {
    details: GitLabWorkItemDetails
  }

export function GitLabReviewersBox({
  details,
  handleChangeReviewer,
  loadGitLabReviewerOptions,
  reviewerDraftId,
  reviewerOptions,
  reviewerOptionsLoading,
  reviewerUpdating,
  setReviewerDraftId
}: Props): React.JSX.Element {
  const t = useTranslate()
  const currentReviewers = dedupeGitLabUsers(details.reviewers ?? [])
  const currentReviewerKeys = new Set(currentReviewers.map(gitLabUserKey))
  const reviewerOptionRows = dedupeGitLabUsers([
    ...(reviewerOptions ?? []),
    ...currentReviewers
  ]).filter((user) => !currentReviewerKeys.has(gitLabUserKey(user)))
  const { approvalState } = details
  const approvalSummary = approvalState ? formatGitLabApprovalSummary(approvalState, t) : null

  return (
    <div className="mb-4 rounded-md border border-border/50 bg-muted/20 p-3">
      <div className="flex items-center justify-between gap-2">
        <div>
          <div className="text-xs font-medium text-foreground">
            {t('auto.components.GitLabItemDialog.4f9313984d', 'Reviewers')}
          </div>
          {approvalSummary ? (
            <div className="mt-0.5 text-[11px] text-muted-foreground">{approvalSummary}</div>
          ) : null}
        </div>
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={reviewerOptionsLoading}
          onClick={() => void loadGitLabReviewerOptions()}
        >
          {reviewerOptionsLoading ? <LoaderCircle className="size-3 animate-spin" /> : null}
          {t('auto.components.GitLabItemDialog.cb55b0390f', 'Manage')}
        </Button>
      </div>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {currentReviewers.length > 0 ? (
          currentReviewers.map((reviewer) => (
            <span
              key={gitLabUserKey(reviewer)}
              className="inline-flex h-6 items-center gap-1 rounded-full border border-border/50 bg-background px-2 text-[11px] text-foreground"
            >
              {reviewer.username}
              <button
                type="button"
                disabled={reviewerUpdating}
                onClick={() => void handleChangeReviewer(reviewer, false)}
                className="rounded-full p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
                aria-label={t(
                  'auto.components.GitLabItemDialog.1b19cdc510',
                  'Remove reviewer {{value0}}',
                  { value0: reviewer.username }
                )}
              >
                <X className="size-3" />
              </button>
            </span>
          ))
        ) : (
          <span className="text-[11px] text-muted-foreground">
            {t('auto.components.GitLabItemDialog.474b50d988', 'No reviewers.')}
          </span>
        )}
      </div>
      {reviewerOptions ? (
        <div className="mt-2 flex items-center gap-2">
          <select
            value={reviewerDraftId}
            disabled={reviewerUpdating || reviewerOptionRows.length === 0}
            onChange={(event) => setReviewerDraftId(event.target.value)}
            aria-label={t('auto.components.GitLabItemDialog.05939e977d', 'Add reviewer')}
            className="h-8 min-w-0 flex-1 rounded-md border border-input bg-background px-2 text-xs text-foreground"
          >
            <option value="">
              {t('auto.components.GitLabItemDialog.05939e977d', 'Add reviewer')}
            </option>
            {reviewerOptionRows.map((reviewer) => (
              <option key={gitLabUserKey(reviewer)} value={gitLabUserKey(reviewer)}>
                {reviewer.username}
              </option>
            ))}
          </select>
          <Button
            type="button"
            size="xs"
            disabled={!reviewerDraftId || reviewerUpdating}
            onClick={() => {
              const reviewer = reviewerOptionRows.find(
                (user) => gitLabUserKey(user) === reviewerDraftId
              )
              if (reviewer) {
                void handleChangeReviewer(reviewer, true)
              }
            }}
          >
            {reviewerUpdating ? <LoaderCircle className="size-3 animate-spin" /> : null}
            {t('auto.components.GitLabItemDialog.7a2117129a', 'Add')}
          </Button>
        </div>
      ) : null}
      {approvalState?.rules.length ? (
        <div className="mt-2 space-y-1 border-t border-border/40 pt-2">
          {approvalState.rules.map((rule) => (
            <div
              key={rule.id}
              className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground"
            >
              <span className="min-w-0 truncate">{rule.name}</span>
              <span>
                {rule.approved
                  ? t('auto.components.GitLabItemDialog.22511537d2', 'Approved')
                  : t('auto.components.GitLabItemDialog.6de8ce0cc6', '{{value0}} required', {
                      value0: rule.approvalsRequired
                    })}
              </span>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  )
}
