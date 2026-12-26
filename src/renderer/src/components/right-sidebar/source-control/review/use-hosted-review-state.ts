import { useMemo, useRef, useState } from 'react'
import { localizedHostedReviewCopy } from '@/i18n/hosted-review-localized-copy'
import { hostedReviewBaseMatchesHead } from '#shared/source-control/hosted-review/hosted-review-refs'
import {
  opensInForkParent,
  type HostedReviewInfo
} from '#shared/source-control/hosted-review/hosted-review-contracts'
import { isGitHubPRSuppressed } from '../../../../../../shared/worktree/hosted-review/github-pr-suppression'
import { resolveHostedReviewCreationProvider } from '../../../../../../shared/source-control/hosted-review/hosted-review-creation-providers'
import { isStaleMergedGitHubReviewForHead } from '@/store/slices/hosted-review/hosted-review-cache-state'
import type { SourceControlWorktreeContext } from '../listing/use-worktree-context'
import type {
  HostedReviewCreationProviderHint,
  HostedReviewCreationRequestState,
  HostedReviewCreationState
} from './hosted-review-creation-state'
import { useTranslate } from '@/i18n/use-translate'

/** Scope both cached reviews and eligibility so previous-target responses are ignored. */
export function useSourceControlHostedReviewState({
  activePrFromQueue,
  activeRepo,
  activeRepoId,
  activeWorktreeId,
  branchName,
  currentHeadOid,
  hostedReviewCacheKey,
  hostedReviewEntryData,
  linkedPR,
  suppressedGitHubPR
}: {
  activePrFromQueue: SourceControlWorktreeContext['activePrFromQueue']
  activeRepo: SourceControlWorktreeContext['activeRepo']
  activeRepoId: string | null
  activeWorktreeId: string | null
  branchName: string
  currentHeadOid?: string | null
  hostedReviewCacheKey: string | null
  hostedReviewEntryData: SourceControlWorktreeContext['hostedReviewEntryData']
  linkedPR: number | null
  suppressedGitHubPR: number | null
}) {
  const t = useTranslate()
  const [hostedReviewCreationState, setHostedReviewCreationState] =
    useState<HostedReviewCreationState | null>(null)
  const [hostedReviewCreationRequestState, setHostedReviewCreationRequestState] =
    useState<HostedReviewCreationRequestState | null>(null)
  const hostedReviewCreationProviderHintRef = useRef<HostedReviewCreationProviderHint>({
    repoId: null,
    worktreeId: null,
    branch: '',
    provider: 'github'
  })

  const scopedHostedReviewCreation =
    hostedReviewCreationState &&
    activeRepoId === hostedReviewCreationState.repoId &&
    activeWorktreeId === hostedReviewCreationState.worktreeId &&
    branchName === hostedReviewCreationState.branch
      ? hostedReviewCreationState.data
      : null
  const currentPrFromQueue = isStaleMergedGitHubReviewForHead(
    { data: activePrFromQueue },
    currentHeadOid
  )
    ? null
    : activePrFromQueue
  const currentHostedReview = isStaleMergedGitHubReviewForHead(
    { data: hostedReviewEntryData },
    currentHeadOid
  )
    ? null
    : hostedReviewEntryData
  const rawHostedReview: HostedReviewInfo | null = useMemo(() => {
    if (!hostedReviewCacheKey) {
      return null
    }
    if (currentPrFromQueue) {
      return { provider: 'github', ...currentPrFromQueue, status: currentPrFromQueue.checksStatus }
    }
    return currentHostedReview
  }, [currentPrFromQueue, hostedReviewCacheKey, currentHostedReview])
  const hasSuppressedGitHubPR =
    rawHostedReview?.provider === 'github' &&
    isGitHubPRSuppressed({ linkedPR, suppressedGitHubPR }, rawHostedReview.number)
  const hostedReview = hasSuppressedGitHubPR ? null : rawHostedReview
  const originRefusesDefaultBranch =
    activeRepo &&
    scopedHostedReviewCreation?.fork &&
    scopedHostedReviewCreation.blockedReason !== 'existing_review' &&
    !opensInForkParent(scopedHostedReviewCreation.fork, activeRepo) &&
    hostedReviewBaseMatchesHead(scopedHostedReviewCreation.defaultBaseRef ?? '', branchName)
  const hostedReviewCreation =
    // Eligibility looks the number up in the fork, so it misses the open review in the parent.
    rawHostedReview &&
    (hasSuppressedGitHubPR ||
      (scopedHostedReviewCreation?.fork && /^(open|draft)$/.test(rawHostedReview.state)))
      ? {
          provider: 'github' as const,
          review: { number: rawHostedReview.number, url: rawHostedReview.url },
          canCreate: false,
          blockedReason: 'existing_review' as const,
          nextAction: 'open_existing_review' as const,
          reviewLookupOutcome: 'found' as const
        }
      : originRefusesDefaultBranch
        ? // Refuse before Create PR commits or pushes the fork's default branch.
          {
            ...scopedHostedReviewCreation,
            canCreate: false,
            blockedReason: 'default_branch' as const,
            nextAction: null
          }
        : scopedHostedReviewCreation
  const hostedReviewCreateProvider = resolveHostedReviewCreationProvider(
    hostedReviewCreation?.provider
  )
  const hostedReviewCreateCopy = localizedHostedReviewCopy(hostedReviewCreateProvider, t)

  return {
    currentPrFromQueue,
    hasSuppressedGitHubPR,
    hostedReview,
    hostedReviewCreateCopy,
    hostedReviewCreateProvider,
    hostedReviewCreation,
    hostedReviewCreationProviderHintRef,
    hostedReviewCreationRequestState,
    setHostedReviewCreationRequestState,
    setHostedReviewCreationState
  }
}

export type SourceControlHostedReviewState = ReturnType<typeof useSourceControlHostedReviewState>
