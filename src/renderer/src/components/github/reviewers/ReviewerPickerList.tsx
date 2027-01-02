import React, { useLayoutEffect, useRef } from 'react'
import { Check } from 'lucide-react'
import { cn } from '@/lib/class-names'
import type { GitHubAssignableUser } from '#shared/github/pull-requests/pull-request-types'
import type { ReviewerPickerRows } from './use-reviewer-picker-rows'

export type ReviewerPickerListCopy = {
  loading: string
  suggestions: string
  everyoneElse: string
  noMatches: string
  openDetails: string
}

type ReviewerPickerRowState = {
  suggested: boolean
  selected: boolean
  active: boolean
  index: number
  highlightProps: Pick<React.ComponentProps<'button'>, 'onMouseEnter' | 'onMouseMove'> & {
    'data-active-reviewer': true | undefined
  }
}

const NOTE_CLASS = 'px-3 py-2 text-[13px] text-muted-foreground'

function ReviewerPickerHeading({ children }: { children: string }): React.JSX.Element {
  return (
    <div className="border-b border-border/70 bg-muted/50 px-3 py-1.5 text-[12px] font-semibold text-foreground">
      {children}
    </div>
  )
}

export function ReviewerPickerList({
  id,
  rows,
  copy,
  loading,
  error,
  hasReviewerMetadata,
  selectedReviewerLogins,
  emptyNoteClassName,
  renderRow
}: {
  id?: string
  rows: ReviewerPickerRows
  copy: ReviewerPickerListCopy
  loading: boolean
  error: string | null
  hasReviewerMetadata: boolean
  selectedReviewerLogins: ReadonlySet<string>
  emptyNoteClassName?: string
  renderRow: (reviewer: GitHubAssignableUser, state: ReviewerPickerRowState) => React.JSX.Element
}): React.JSX.Element {
  const {
    suggestedReviewerRows,
    everyoneElseReviewerRows,
    keyboardActiveReviewerIndex,
    setActiveReviewerIndex
  } = rows
  const listRef = useRef<HTMLDivElement>(null)
  const activeLogin = rows.actionableReviewerRows[rows.activeReviewerIndex]?.login
  useLayoutEffect(() => {
    if (!loading && keyboardActiveReviewerIndex !== null) {
      listRef.current
        ?.querySelector('[data-active-reviewer]')
        ?.scrollIntoView?.({ block: 'nearest' })
    }
  }, [activeLogin, keyboardActiveReviewerIndex, loading])

  const renderReviewer = (
    reviewer: GitHubAssignableUser,
    index: number,
    suggested: boolean
  ): React.JSX.Element => {
    const active = activeLogin === reviewer.login
    return (
      <React.Fragment key={reviewer.login}>
        {renderRow(reviewer, {
          suggested,
          selected: selectedReviewerLogins.has(reviewer.login.toLowerCase()),
          active,
          index,
          highlightProps: {
            'data-active-reviewer': active || undefined,
            // Arrow-key scrolling under a resting pointer fires mouseenter, which must not move the highlight.
            onMouseEnter: () => {
              if (keyboardActiveReviewerIndex === null) {
                setActiveReviewerIndex(index)
              }
            },
            onMouseMove: () => {
              if (!active) {
                setActiveReviewerIndex(index)
              }
            }
          }
        })}
      </React.Fragment>
    )
  }
  return (
    <div
      ref={listRef}
      id={id}
      className="min-h-0 flex-1 overflow-y-auto scrollbar-sleek"
      // Wheel scrolling hands the highlight back to the pointer.
      onWheel={() => {
        if (keyboardActiveReviewerIndex !== null) {
          setActiveReviewerIndex(rows.activeReviewerIndex)
        }
      }}
    >
      {loading ? (
        <div className={NOTE_CLASS}>{copy.loading}</div>
      ) : rows.filteredReviewerCandidates.length > 0 ? (
        <>
          {suggestedReviewerRows.length > 0 ? (
            <>
              <ReviewerPickerHeading>{copy.suggestions}</ReviewerPickerHeading>
              {suggestedReviewerRows.map((reviewer, index) =>
                renderReviewer(reviewer, index, true)
              )}
            </>
          ) : null}
          <ReviewerPickerHeading>{copy.everyoneElse}</ReviewerPickerHeading>
          {error ? (
            <div
              className={cn(
                NOTE_CLASS,
                'wrap-anywhere',
                everyoneElseReviewerRows.length > 0 && 'border-b border-border/70',
                emptyNoteClassName
              )}
            >
              {error}
            </div>
          ) : null}
          {everyoneElseReviewerRows.length > 0 ? (
            everyoneElseReviewerRows.map((reviewer, index) =>
              renderReviewer(reviewer, suggestedReviewerRows.length + index, false)
            )
          ) : error ? null : (
            <div className={NOTE_CLASS}>{copy.noMatches}</div>
          )}
        </>
      ) : (
        <div className={cn(NOTE_CLASS, 'wrap-anywhere', emptyNoteClassName)}>
          {error ?? (hasReviewerMetadata ? copy.noMatches : copy.openDetails)}
        </div>
      )}
    </div>
  )
}

export function ReviewerPickerRowContent({
  reviewer,
  selected,
  avatar,
  suggestedNote
}: {
  reviewer: GitHubAssignableUser
  selected: boolean
  avatar: React.JSX.Element
  suggestedNote: string | null
}): React.JSX.Element {
  return (
    <>
      <span className="flex size-4 shrink-0 items-center justify-center text-foreground">
        {selected ? <Check className="size-3.5" /> : null}
      </span>
      {avatar}
      <span className="min-w-0 flex-1">
        <span className="block truncate">
          <span className="font-semibold text-foreground">{reviewer.login}</span>
          {reviewer.name ? (
            <span className="ml-1 font-normal text-muted-foreground">{reviewer.name}</span>
          ) : null}
        </span>
        {suggestedNote ? (
          <span className="block truncate text-[12px] leading-4 text-muted-foreground">
            {suggestedNote}
          </span>
        ) : null}
      </span>
    </>
  )
}
