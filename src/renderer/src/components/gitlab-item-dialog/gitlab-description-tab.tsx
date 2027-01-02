import { useFieldError, useSubmitAttempt } from '@/components/ui/field-error'
import { useId } from 'react'
import { Check, LoaderCircle, Pencil, X } from 'lucide-react'
import CommentMarkdown from '@/components/comment-markdown/CommentMarkdown'
import { Button } from '@/components/ui/button'
import { TabsContent } from '@/components/ui/tabs'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import type { GitLabMRApprovalState, GitLabWorkItem } from '#shared/gitlab/gitlab-types'
import {
  dedupeGitLabUsers,
  gitLabUserKey,
  normalizeGitLabLabels,
  parseGitLabLabelDraft,
  toggleGitLabLabelDraft
} from './gitlab-item-dialog-parts'
import { gitLabEmojiMarkdown } from './gitlab-emoji-shortcodes'
import type { GitLabDetailsEditing } from './use-gitlab-details-editing'
import type { GitLabItemDialogState } from './use-gitlab-item-dialog-state'
import type { GitLabReviewActions } from './use-gitlab-review-actions'

type Props = {
  item: GitLabWorkItem
  state: GitLabItemDialogState
  detailsEditing: GitLabDetailsEditing
  reviewActions: GitLabReviewActions
}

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

export function GitLabDescriptionTab({ item, state, detailsEditing, reviewActions }: Props) {
  const t = useTranslate()
  const titleFieldId = useId()
  const bodyFieldId = useId()
  const labelsFieldId = useId()
  const {
    bodyDraft,
    details,
    detailsSaving,
    editingDetails,
    error,
    labelDraft,
    labelOptions,
    labelOptionsLoading,
    loading,
    reviewerDraftId,
    reviewerOptions,
    reviewerOptionsLoading,
    reviewerUpdating,
    setBodyDraft,
    setLabelDraft,
    setReviewerDraftId,
    setTitleDraft,
    titleDraft
  } = state
  const { handleCancelDetailsEdit, handleSaveDetails, handleStartDetailsEdit } = detailsEditing
  const { handleChangeReviewer, loadGitLabReviewerOptions } = reviewActions
  const [attempted, setAttempted] = useSubmitAttempt(editingDetails)
  const titleField = useFieldError(attempted && !titleDraft.trim())
  const isMR = item.type === 'mr'
  const visibleLabels = normalizeGitLabLabels(details?.item.labels ?? item.labels ?? [])
  const labelSuggestionOptions = normalizeGitLabLabels([
    ...(labelOptions ?? []),
    ...visibleLabels,
    ...parseGitLabLabelDraft(labelDraft)
  ])
  const currentReviewers = dedupeGitLabUsers(details?.reviewers ?? [])
  const currentReviewerKeys = new Set(currentReviewers.map(gitLabUserKey))
  const reviewerOptionRows = dedupeGitLabUsers([
    ...(reviewerOptions ?? []),
    ...currentReviewers
  ]).filter((user) => !currentReviewerKeys.has(gitLabUserKey(user)))
  const approvalState = details?.approvalState
  const approvalSummary = approvalState ? formatGitLabApprovalSummary(approvalState, t) : null

  return (
    <TabsContent value="description" className="mt-0">
      {details && isMR ? (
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
      ) : null}
      {loading && !details ? (
        <div className="flex items-center justify-center py-12">
          <LoaderCircle className="size-5 animate-spin text-muted-foreground" />
        </div>
      ) : error && !details ? null : editingDetails ? (
        <form
          data-gitlab-details-editor
          className="space-y-3"
          onKeyDown={(event) => {
            if (event.key === 'Escape' && !isImeOwnedKeyboardEvent(event) && !detailsSaving) {
              event.preventDefault()
              handleCancelDetailsEdit()
            }
          }}
          onSubmit={(event) => {
            event.preventDefault()
            setAttempted(true)
            if (titleDraft.trim()) {
              void handleSaveDetails()
            }
          }}
        >
          <div>
            <label
              htmlFor={titleFieldId}
              className="mb-1 block text-xs font-medium text-muted-foreground"
            >
              {t('auto.components.GitLabItemDialog.89f3f19368', 'Title')}
            </label>
            <input
              {...titleField.props}
              id={titleFieldId}
              value={titleDraft}
              onChange={(event) => setTitleDraft(event.target.value)}
              disabled={detailsSaving}
              className="h-9 w-full rounded-md border border-input bg-transparent px-2.5 text-sm shadow-xs focus:border-ring focus:outline-none focus:ring-[3px] focus:ring-ring/50 aria-invalid:border-destructive aria-invalid:focus:ring-destructive/20"
            />
            {titleField.hint}
          </div>
          <div>
            <label
              htmlFor={bodyFieldId}
              className="mb-1 block text-xs font-medium text-muted-foreground"
            >
              {t('auto.components.GitLabItemDialog.908d8d2a73', 'Description')}
            </label>
            <textarea
              id={bodyFieldId}
              value={bodyDraft}
              onChange={(event) => setBodyDraft(event.target.value)}
              rows={8}
              disabled={detailsSaving}
              className="min-h-40 w-full resize-y rounded-md border border-input bg-transparent px-2.5 py-2 text-sm shadow-xs focus:border-ring focus:outline-none focus:ring-[3px] focus:ring-ring/50"
            />
          </div>
          <div>
            <label
              htmlFor={labelsFieldId}
              className="mb-1 block text-xs font-medium text-muted-foreground"
            >
              {t('auto.components.GitLabItemDialog.dde24ade55', 'Labels')}
            </label>
            <input
              id={labelsFieldId}
              value={labelDraft}
              onChange={(event) => setLabelDraft(event.target.value)}
              disabled={detailsSaving}
              placeholder={t('auto.components.GitLabItemDialog.3c0b6ccca7', 'bug, backend')}
              className="h-9 w-full rounded-md border border-input bg-transparent px-2.5 text-sm shadow-xs focus:border-ring focus:outline-none focus:ring-[3px] focus:ring-ring/50"
            />
            {labelOptionsLoading || labelSuggestionOptions.length > 0 ? (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {labelOptionsLoading ? (
                  <span className="inline-flex h-6 items-center gap-1 rounded-full border border-border/50 px-2 text-[11px] text-muted-foreground">
                    <LoaderCircle className="size-3 animate-spin" />
                    {t('auto.components.GitLabItemDialog.717b706849', 'Loading labels')}
                  </span>
                ) : null}
                {labelSuggestionOptions.map((label) => {
                  const selected = parseGitLabLabelDraft(labelDraft).some(
                    (item) => item.toLowerCase() === label.toLowerCase()
                  )
                  return (
                    <button
                      key={label}
                      type="button"
                      disabled={detailsSaving}
                      onClick={() => setLabelDraft(toggleGitLabLabelDraft(labelDraft, label))}
                      className={cn(
                        'inline-flex h-6 items-center gap-1 rounded-full border px-2 text-[11px] transition-colors',
                        selected
                          ? 'border-primary/40 bg-primary/10 text-primary'
                          : 'border-border/50 bg-muted/30 text-muted-foreground hover:bg-muted/60'
                      )}
                    >
                      {selected ? <Check className="size-3" /> : null}
                      {label}
                    </button>
                  )
                })}
              </div>
            ) : null}
          </div>
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={detailsSaving}
              onClick={handleCancelDetailsEdit}
            >
              <X className="size-3.5" />
              {t('auto.components.GitLabItemDialog.f72fad3b16', 'Cancel')}
            </Button>
            <Button type="submit" size="sm" disabled={detailsSaving}>
              {detailsSaving ? (
                <LoaderCircle className="size-3.5 animate-spin" />
              ) : (
                <Check className="size-3.5" />
              )}
              {t('auto.components.GitLabItemDialog.93f79a3fc1', 'Save')}
            </Button>
          </div>
        </form>
      ) : details?.body ? (
        <div>
          {isMR && details ? (
            <div className="mb-3 flex justify-end">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleStartDetailsEdit}
                className="gap-1.5"
              >
                <Pencil className="size-3.5" />
                {t('auto.components.GitLabItemDialog.da4174b00f', 'Edit')}
              </Button>
            </div>
          ) : null}
          <CommentMarkdown
            content={details.body}
            extension={gitLabEmojiMarkdown}
            variant="document"
            className="min-w-0 max-w-full overflow-hidden break-words text-[13px] leading-relaxed [&_a]:break-all [&_code]:break-words [&_pre]:max-w-full"
          />
        </div>
      ) : (
        <div>
          {isMR && details ? (
            <div className="mb-3 flex justify-end">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleStartDetailsEdit}
                className="gap-1.5"
              >
                <Pencil className="size-3.5" />
                {t('auto.components.GitLabItemDialog.da4174b00f', 'Edit')}
              </Button>
            </div>
          ) : null}
          <p className="text-sm text-muted-foreground">
            {t('auto.components.GitLabItemDialog.14423484db', 'No description.')}
          </p>
        </div>
      )}
    </TabsContent>
  )
}
