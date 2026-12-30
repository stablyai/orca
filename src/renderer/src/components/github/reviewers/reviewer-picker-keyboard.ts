import type { KeyboardEvent } from 'react'
import type { GitHubAssignableUser } from '../../../../../shared/github/pull-requests/pull-request-types'
import type { ReviewerPickerRows } from './use-reviewer-picker-rows'

export function handleReviewerPickerKeyDown(
  event: KeyboardEvent<HTMLInputElement>,
  {
    actionableReviewerRows: rows,
    activeReviewerIndex,
    setActiveReviewerIndex
  }: Pick<
    ReviewerPickerRows,
    'actionableReviewerRows' | 'activeReviewerIndex' | 'setActiveReviewerIndex'
  >,
  actions: {
    onSelect: (reviewer: GitHubAssignableUser) => void
    onSubmitInput: () => void
    onClose: () => void
  }
): void {
  if (event.key === 'ArrowDown' && rows.length > 0) {
    event.preventDefault()
    setActiveReviewerIndex((current) => (current + 1) % rows.length, 'keyboard')
  } else if (event.key === 'ArrowUp' && rows.length > 0) {
    event.preventDefault()
    setActiveReviewerIndex((current) => (current - 1 + rows.length) % rows.length, 'keyboard')
  } else if (event.key === 'Enter') {
    event.preventDefault()
    const activeReviewer = rows[activeReviewerIndex]
    if (activeReviewer) {
      actions.onSelect(activeReviewer)
    } else {
      actions.onSubmitInput()
    }
  } else if (event.key === 'Escape') {
    event.preventDefault()
    actions.onClose()
  }
}
