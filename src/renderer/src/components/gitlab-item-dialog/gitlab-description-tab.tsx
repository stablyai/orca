import { LoaderCircle, Pencil } from 'lucide-react'
import CommentMarkdown from '@/components/comment-markdown/CommentMarkdown'
import { Button } from '@/components/ui/button'
import { useFieldError, useSubmitAttempt } from '@/components/ui/field-error'
import { TabsContent } from '@/components/ui/tabs'
import { useTranslate } from '@/i18n/use-translate'
import type { GitLabWorkItem } from '#shared/gitlab/gitlab-types'
import { GitLabDetailsForm } from './gitlab-details-form'
import { gitLabEmojiMarkdown } from './gitlab-emoji-shortcodes'
import { GitLabReviewersBox } from './gitlab-reviewers-box'
import type { GitLabDetailsEditing } from './use-gitlab-details-editing'
import type { GitLabItemDialogState } from './use-gitlab-item-dialog-state'
import type { GitLabReviewActions } from './use-gitlab-review-actions'

type Props = {
  item: GitLabWorkItem
  state: GitLabItemDialogState
  detailsEditing: GitLabDetailsEditing
  reviewActions: GitLabReviewActions
}

export function GitLabDescriptionTab({ item, state, detailsEditing, reviewActions }: Props) {
  const { details, error, loading } = state
  // Taken out here: both objects change on every comment key press, these handlers do not.
  const {
    editingDetails,
    handleCancelDetailsEdit,
    handleSaveDetails,
    handleStartDetailsEdit,
    titleDraft
  } = detailsEditing
  const { handleChangeReviewer, loadGitLabReviewerOptions } = reviewActions
  // Kept here because another tab unmounts the form, and its title error must still be there on return.
  const [attempted, setAttempted] = useSubmitAttempt(editingDetails)
  const titleField = useFieldError(attempted && !titleDraft.trim())
  const isMR = item.type === 'mr'

  return (
    <TabsContent value="description" className="mt-0">
      {details && isMR ? (
        <GitLabReviewersBox
          details={details}
          handleChangeReviewer={handleChangeReviewer}
          loadGitLabReviewerOptions={loadGitLabReviewerOptions}
          reviewerDraftId={state.reviewerDraftId}
          reviewerOptions={state.reviewerOptions}
          reviewerOptionsLoading={state.reviewerOptionsLoading}
          reviewerUpdating={state.reviewerUpdating}
          setReviewerDraftId={state.setReviewerDraftId}
        />
      ) : null}
      {loading && !details ? (
        <div className="flex items-center justify-center py-12">
          <LoaderCircle className="size-5 animate-spin text-muted-foreground" />
        </div>
      ) : error && !details ? null : editingDetails ? (
        <GitLabDetailsForm
          itemLabels={details?.item.labels ?? item.labels ?? []}
          bodyDraft={detailsEditing.bodyDraft}
          detailsSaving={detailsEditing.detailsSaving}
          handleCancelDetailsEdit={handleCancelDetailsEdit}
          handleSaveDetails={handleSaveDetails}
          labelDraft={detailsEditing.labelDraft}
          labelOptions={detailsEditing.labelOptions}
          labelOptionsLoading={detailsEditing.labelOptionsLoading}
          setBodyDraft={detailsEditing.setBodyDraft}
          setLabelDraft={detailsEditing.setLabelDraft}
          setTitleDraft={detailsEditing.setTitleDraft}
          titleDraft={titleDraft}
          titleField={titleField}
          onSubmitAttempt={() => setAttempted(true)}
        />
      ) : (
        <GitLabDescriptionText
          body={details?.body}
          onEdit={isMR && details ? handleStartDetailsEdit : null}
        />
      )}
    </TabsContent>
  )
}

function GitLabDescriptionText({
  body,
  onEdit
}: {
  body: string | undefined
  onEdit: (() => void) | null
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div>
      {onEdit ? (
        <div className="mb-3 flex justify-end">
          <Button type="button" variant="outline" size="sm" onClick={onEdit}>
            <Pencil className="size-3.5" />
            {t('auto.components.GitLabItemDialog.da4174b00f', 'Edit')}
          </Button>
        </div>
      ) : null}
      {body ? (
        <CommentMarkdown
          content={body}
          extension={gitLabEmojiMarkdown}
          variant="document"
          className="min-w-0 max-w-full overflow-hidden break-words text-[13px] leading-relaxed [&_a]:break-all [&_code]:break-words [&_pre]:max-w-full"
        />
      ) : (
        <p className="text-sm text-muted-foreground">
          {t('auto.components.GitLabItemDialog.14423484db', 'No description.')}
        </p>
      )}
    </div>
  )
}
