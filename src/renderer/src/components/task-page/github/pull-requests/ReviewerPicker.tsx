import type { Dispatch, RefCallback, SetStateAction } from 'react'

import type { useFieldError } from '@/components/ui/field-error'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { Input } from '@/components/ui/input'
import { PopoverContent } from '@/components/ui/popover'

import type { GitHubAssignableUser } from '../../../../../../shared/github/pull-requests/pull-request-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import {
  ReviewerPickerList,
  ReviewerPickerRowContent
} from '@/components/github/reviewers/ReviewerPickerList'
import { handleReviewerPickerKeyDown } from '@/components/github/reviewers/reviewer-picker-keyboard'
import type { ReviewerPickerRows } from '@/components/github/reviewers/use-reviewer-picker-rows'
import { GitHubUserAvatar } from '@/components/github/github-user-avatar'

type ReviewerPickerProps = {
  handleRequestReview: (requestedLogins?: string[]) => Promise<void>
  handleReviewerPickerOpenChange: (nextOpen: boolean) => void
  hasReviewerMetadata: boolean
  repo: Repo | null
  rows: ReviewerPickerRows
  requestReviewer: (reviewer: GitHubAssignableUser) => Promise<void>
  reviewerInput: string
  reviewerField: ReturnType<typeof useFieldError>
  reviewerMetadataError: string | null
  reviewerMetadataLoading: boolean
  reviewerPickerMaxHeight: number | null
  reviewerPickerSide: 'top' | 'bottom'
  selectedReviewerLogins: ReadonlySet<string>
  setReviewerInput: Dispatch<SetStateAction<string>>
  setReviewerInputNode: RefCallback<HTMLInputElement>
  submitting: boolean
}

export function TaskPageGitHubReviewerPicker({
  handleRequestReview,
  handleReviewerPickerOpenChange,
  hasReviewerMetadata,
  repo,
  rows,
  requestReviewer,
  reviewerInput,
  reviewerField,
  reviewerMetadataError,
  reviewerMetadataLoading,
  reviewerPickerMaxHeight,
  reviewerPickerSide,
  selectedReviewerLogins,
  setReviewerInput,
  setReviewerInputNode,
  submitting
}: ReviewerPickerProps): React.JSX.Element {
  const t = useTranslate()
  return (
    <PopoverContent
      className="flex w-[330px] flex-col overflow-hidden rounded-md border-border/70 p-0"
      align="start"
      side={reviewerPickerSide}
      sideOffset={6}
      avoidCollisions={false}
      style={{
        maxHeight: reviewerPickerMaxHeight ? `${reviewerPickerMaxHeight}px` : undefined
      }}
      onClick={(event) => event.stopPropagation()}
      onOpenAutoFocus={(event) => {
        event.preventDefault()
      }}
    >
      <div className="border-b border-border/70 px-3 py-2">
        <div className="text-[13px] font-semibold text-foreground">
          {t('auto.components.TaskPage.62c7bd789f', 'Request up to 15 reviewers')}
        </div>
      </div>
      <div className="border-b border-border/70 p-3">
        <Input
          ref={setReviewerInputNode}
          {...reviewerField.props}
          value={reviewerInput}
          onChange={(event) => setReviewerInput(event.target.value)}
          placeholder={t('auto.components.TaskPage.0b9b04f4b5', 'Type or choose a user')}
          disabled={!repo || submitting}
          className="h-8 rounded-md bg-background px-2 text-[13px]"
          aria-label={t('auto.components.TaskPage.0b9b04f4b5', 'Type or choose a user')}
          aria-autocomplete="list"
          onKeyDown={(event) =>
            handleReviewerPickerKeyDown(event, rows, {
              onSelect: (reviewer) => void requestReviewer(reviewer),
              onSubmitInput: () => void handleRequestReview(),
              onClose: () => handleReviewerPickerOpenChange(false)
            })
          }
        />
        {reviewerField.hint}
      </div>
      <ReviewerPickerList
        rows={rows}
        copy={{
          loading: t('auto.components.TaskPage.0eacf48491', 'Loading…'),
          suggestions: t('auto.components.TaskPage.3ace2e6bcf', 'Suggestions'),
          everyoneElse: t('auto.components.TaskPage.67755a83a1', 'Everyone else'),
          noMatches: t('auto.components.TaskPage.8a22eb3f7b', 'No matching reviewers.'),
          openDetails: t(
            'auto.components.TaskPage.9e03c17847',
            'Open the PR details to view current reviewers.'
          )
        }}
        loading={reviewerMetadataLoading}
        error={reviewerMetadataError}
        hasReviewerMetadata={hasReviewerMetadata}
        selectedReviewerLogins={selectedReviewerLogins}
        renderRow={(reviewer, { suggested, selected, active, index }) => (
          <button
            type="button"
            data-active-reviewer={active || undefined}
            className={cn(
              'flex min-h-10 w-full items-center gap-2 border-b border-border/50 px-3 py-2 text-left text-[13px] outline-none last:border-b-0 hover:bg-accent/70',
              active && 'bg-accent text-accent-foreground',
              selected && 'font-medium'
            )}
            // Scrolling under a resting pointer fires mouseenter, which would undo arrow-key moves.
            onMouseMove={() => {
              if (!active) {
                rows.setActiveReviewerIndex(index)
              }
            }}
            onMouseDown={(event) => {
              event.preventDefault()
              void requestReviewer(reviewer)
            }}
          >
            <ReviewerPickerRowContent
              reviewer={reviewer}
              selected={selected}
              avatar={
                <GitHubUserAvatar
                  login={reviewer.login}
                  name={reviewer.name}
                  avatarUrl={reviewer.avatarUrl}
                  className="size-5"
                />
              }
              suggestedNote={
                suggested
                  ? t('auto.components.TaskPage.5d4fd69a6a', 'Recently active in this pull request')
                  : null
              }
            />
          </button>
        )}
      />
    </PopoverContent>
  )
}
