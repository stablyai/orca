import React, { useId } from 'react'
import { LoaderCircle, Pencil } from 'lucide-react'
import { GitHubUserAvatar } from '@/components/github/github-user-avatar'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/class-names'
import type { GitHubAssignableUser } from '../../../../../shared/github/pull-requests/pull-request-types'
import { ReviewerPickerList, ReviewerPickerRowContent } from './ReviewerPickerList'
import { handleReviewerPickerKeyDown } from './reviewer-picker-keyboard'
import type { ReviewersPanelCopy, ReviewersPanelSurface } from './reviewers-panel-surface'
import type { useReviewersPanel } from './use-reviewers-panel'

function ApiOnlyAvatar({ reviewer }: { reviewer: GitHubAssignableUser }): React.JSX.Element {
  return reviewer.avatarUrl ? (
    <img src={reviewer.avatarUrl} alt="" className="size-5 shrink-0 rounded-full" />
  ) : (
    <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-muted text-[10px] font-medium text-muted-foreground">
      {reviewer.login.slice(0, 1).toUpperCase()}
    </span>
  )
}

export function ReviewersPanelPicker({
  panel,
  inputRef,
  surface,
  copy
}: {
  panel: Omit<ReturnType<typeof useReviewersPanel>, 'inputRef'>
  inputRef: React.RefObject<HTMLInputElement | null>
  surface: ReviewersPanelSurface
  copy: ReviewersPanelCopy
}): React.JSX.Element {
  const { open, rows, submitting, reviewerField, toggleReviewer } = panel
  const listId = useId()
  const rowId = (index: number): string => `${listId}-${index}`
  const disabled = submitting || !panel.canRequestReview
  return (
    <Popover open={open} onOpenChange={panel.onOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          aria-label={copy.reviewer}
          className="rounded p-0.5 text-muted-foreground transition hover:bg-accent hover:text-foreground disabled:opacity-50"
        >
          {submitting ? (
            <LoaderCircle className="size-3 animate-spin" />
          ) : (
            <Pencil className="size-3" />
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent
        className="flex max-h-[420px] w-[330px] flex-col overflow-hidden rounded-md border-border/70 p-0"
        align="end"
        side="bottom"
        sideOffset={6}
        onOpenAutoFocus={(event) => {
          event.preventDefault()
        }}
      >
        <div className="border-b border-border/70 p-2">
          <Input
            ref={inputRef}
            {...reviewerField.props}
            value={panel.reviewerInput}
            onChange={(event) => panel.setReviewerInput(event.target.value)}
            disabled={disabled}
            placeholder={copy.inputPlaceholder}
            aria-label={copy.reviewer}
            aria-expanded={open}
            aria-haspopup="listbox"
            {...(surface.comboboxSemantics
              ? {
                  role: 'combobox',
                  'aria-controls': listId,
                  'aria-activedescendant': rows.actionableReviewerRows[rows.activeReviewerIndex]
                    ? rowId(rows.activeReviewerIndex)
                    : undefined
                }
              : {})}
            className="h-8 min-w-0 cursor-text rounded-md border-border/50 bg-background text-xs"
            onKeyDown={(event) =>
              handleReviewerPickerKeyDown(event, rows, {
                onSelect: (reviewer) => void toggleReviewer(reviewer),
                onSubmitInput: panel.requestTypedReviewers,
                onClose: () => panel.onOpenChange(false)
              })
            }
          />
          {reviewerField.hint}
        </div>
        <ReviewerPickerList
          id={surface.comboboxSemantics ? listId : undefined}
          rows={rows}
          copy={copy.list}
          loading={panel.metadataLoading}
          error={panel.metadataError}
          hasReviewerMetadata={panel.hasReviewerMetadata}
          selectedReviewerLogins={panel.selectedReviewerLogins}
          emptyNoteClassName="wrap-anywhere"
          renderRow={(reviewer, { suggested, selected, active, index }) => (
            <button
              id={surface.comboboxSemantics ? rowId(index) : undefined}
              type="button"
              data-active-reviewer={active || undefined}
              disabled={surface.disableRowsWhileSubmitting && disabled}
              aria-label={
                selected
                  ? copy.unrequestReviewer(reviewer.login)
                  : copy.requestReviewer(reviewer.login)
              }
              aria-pressed={selected}
              className={cn(
                'flex min-h-10 w-full items-center gap-2 border-b border-border/70 px-3 py-2 text-left text-[13px] outline-none last:border-b-0 hover:bg-accent/70 focus-visible:bg-accent focus-visible:text-accent-foreground disabled:pointer-events-none disabled:opacity-50',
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
              }}
              onFocus={() => rows.setActiveReviewerIndex(index)}
              onClick={() => void toggleReviewer(reviewer)}
            >
              <ReviewerPickerRowContent
                reviewer={reviewer}
                selected={selected}
                avatar={
                  surface.rowAvatar === 'api-only' ? (
                    <ApiOnlyAvatar reviewer={reviewer} />
                  ) : (
                    <GitHubUserAvatar
                      login={reviewer.login}
                      name={reviewer.name}
                      avatarUrl={reviewer.avatarUrl}
                      className="size-5"
                    />
                  )
                }
                suggestedNote={suggested ? copy.suggestedNote : null}
              />
            </button>
          )}
        />
      </PopoverContent>
    </Popover>
  )
}
