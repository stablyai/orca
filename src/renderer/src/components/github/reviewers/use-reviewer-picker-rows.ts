import { useCallback, useMemo, useState } from 'react'
import {
  filterGitHubPRReviewerCandidates,
  getGitHubPRReviewerQueryState
} from '@/components/github/github-pr-reviewer-candidate-filter'
import type { GitHubAssignableUser } from '../../../../../shared/github/pull-requests/pull-request-types'
import { mergeReviewerSuggestions } from './reviewer-suggestions'

export type ReviewerPickerRows = {
  reviewerCandidates: GitHubAssignableUser[]
  filteredReviewerCandidates: GitHubAssignableUser[]
  suggestedReviewerRows: GitHubAssignableUser[]
  everyoneElseReviewerRows: GitHubAssignableUser[]
  /** Suggested rows, then everyone else: the order the arrow keys walk. */
  actionableReviewerRows: GitHubAssignableUser[]
  activeReviewerIndex: number
  keyboardActiveReviewerIndex: number | null
  setActiveReviewerIndex: (
    nextIndex: number | ((current: number) => number),
    source?: 'keyboard'
  ) => void
}

export function useReviewerPickerRows({
  author,
  metadataUsers,
  reviewerSeedUsers,
  selectedReviewerLogins,
  reviewerInput,
  backfillSeedNames
}: {
  author: string | null
  metadataUsers: GitHubAssignableUser[]
  reviewerSeedUsers: GitHubAssignableUser[]
  selectedReviewerLogins: ReadonlySet<string>
  reviewerInput: string
  backfillSeedNames: boolean
}): ReviewerPickerRows {
  const [activeCursor, setActiveCursor] = useState({
    resetKey: '',
    query: '',
    index: 0,
    keyboard: false
  })
  const authorLogin = author?.toLowerCase() ?? null
  const reviewerCandidates = useMemo(
    () =>
      mergeReviewerSuggestions(metadataUsers, reviewerSeedUsers, { backfillSeedNames }).filter(
        (user) => user.login.toLowerCase() !== authorLogin
      ),
    [authorLogin, backfillSeedNames, metadataUsers, reviewerSeedUsers]
  )
  const queryState = useMemo(() => getGitHubPRReviewerQueryState(reviewerInput), [reviewerInput])
  const filteredReviewerCandidates = useMemo(
    () => filterGitHubPRReviewerCandidates({ candidates: reviewerCandidates, queryState }),
    [reviewerCandidates, queryState]
  )
  const suggestedReviewerRows = useMemo(() => {
    if (queryState.query.length > 0 || queryState.isTooLarge) {
      return []
    }
    const seed = reviewerSeedUsers.find((user) => {
      const login = user.login.toLowerCase()
      return !selectedReviewerLogins.has(login) && login !== authorLogin
    })
    if (!seed) {
      return []
    }
    const seedLogin = seed.login.toLowerCase()
    return [reviewerCandidates.find((user) => user.login.toLowerCase() === seedLogin) ?? seed]
  }, [authorLogin, queryState, reviewerCandidates, reviewerSeedUsers, selectedReviewerLogins])
  const everyoneElseReviewerRows = useMemo(() => {
    const suggestedLogins = new Set(suggestedReviewerRows.map((user) => user.login.toLowerCase()))
    return filteredReviewerCandidates.filter(
      (user) => !suggestedLogins.has(user.login.toLowerCase())
    )
  }, [filteredReviewerCandidates, suggestedReviewerRows])
  const actionableReviewerRows = useMemo(
    () => [...suggestedReviewerRows, ...everyoneElseReviewerRows],
    [everyoneElseReviewerRows, suggestedReviewerRows]
  )

  const cursorResetKey = `${queryState.query}\u0000${actionableReviewerRows.length}`
  if (activeCursor.resetKey !== cursorResetKey) {
    setActiveCursor({
      resetKey: cursorResetKey,
      query: queryState.query,
      index: 0,
      // A background row-count change must not scroll a list the pointer is driving.
      keyboard: activeCursor.keyboard || activeCursor.query !== queryState.query
    })
  }
  const activeReviewerIndex = activeCursor.resetKey === cursorResetKey ? activeCursor.index : 0
  const setActiveReviewerIndex = useCallback(
    (nextIndex: number | ((current: number) => number), source?: 'keyboard'): void => {
      setActiveCursor((current) => {
        const currentIndex = current.resetKey === cursorResetKey ? current.index : 0
        return {
          resetKey: cursorResetKey,
          query: queryState.query,
          index: typeof nextIndex === 'function' ? nextIndex(currentIndex) : nextIndex,
          keyboard: source === 'keyboard'
        }
      })
    },
    [cursorResetKey, queryState.query]
  )

  return {
    reviewerCandidates,
    filteredReviewerCandidates,
    suggestedReviewerRows,
    everyoneElseReviewerRows,
    actionableReviewerRows,
    activeReviewerIndex,
    keyboardActiveReviewerIndex:
      activeCursor.resetKey === cursorResetKey && activeCursor.keyboard
        ? activeReviewerIndex
        : null,
    setActiveReviewerIndex
  }
}
