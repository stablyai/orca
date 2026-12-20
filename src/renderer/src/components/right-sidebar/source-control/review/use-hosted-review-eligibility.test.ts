// @vitest-environment happy-dom
import { renderHook, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { HostedReviewCreationEligibility } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import { useSourceControlHostedReviewEligibility } from './use-hosted-review-eligibility'
import { useSourceControlHostedReviewState } from './use-hosted-review-state'

function eligibilityFor(defaultBaseRef: string): HostedReviewCreationEligibility {
  return {
    provider: 'github',
    review: null,
    canCreate: true,
    blockedReason: null,
    nextAction: null,
    reviewLookupOutcome: 'not_found',
    defaultBaseRef
  }
}

it('re-fetches eligibility when returning to a generating workspace with cleared local state', async () => {
  const getHostedReviewCreationEligibility = vi.fn(async ({ repoId }: { repoId?: string }) =>
    eligibilityFor(repoId === 'docs' ? 'origin/release' : 'origin/main')
  )
  const { result, rerender } = renderHook(
    ({
      repoId,
      prGenerating,
      hasUncommittedEntries
    }: {
      repoId: string
      prGenerating: boolean
      hasUncommittedEntries: boolean
    }) => {
      const worktreeId = `${repoId}::/${repoId}`
      const branchName = repoId === 'docs' ? 'rewrite-guide' : 'fix-warnings'
      const state = useSourceControlHostedReviewState({
        activePrFromQueue: null,
        activeRepoId: repoId,
        activeWorktreeId: worktreeId,
        branchName,
        hostedReviewCacheKey: null,
        hostedReviewEntryData: null,
        linkedPR: null,
        suppressedGitHubPR: null
      })
      useSourceControlHostedReviewEligibility({
        activeRepoConnectionId: null,
        activeRepoExecutionHostId: 'local',
        activeRepoId: repoId,
        activeRepoPath: `/${repoId}`,
        activeWorktreeId: worktreeId,
        branchName,
        currentHeadOid: 'abc123',
        effectiveBaseRef: null,
        fallbackGitHubPRNumber: null,
        getHostedReviewCreationEligibility,
        hasHostedReviewCreation: state.hostedReviewCreation !== null,
        hasUncommittedEntries,
        isBranchVisible: true,
        isCreatePrIntentInFlight: false,
        isCreatingPr: false,
        isFolder: false,
        linkedAzureDevOpsPR: null,
        linkedBitbucketPR: null,
        linkedGitHubPR: null,
        linkedGitLabMR: null,
        linkedGiteaPR: null,
        prGenerating,
        provisionalHostedReviewProvider: 'github',
        remoteStatus: undefined,
        hostedReviewCreationProviderHintRef: state.hostedReviewCreationProviderHintRef,
        setHostedReviewCreationRequestState: state.setHostedReviewCreationRequestState,
        setHostedReviewCreationState: state.setHostedReviewCreationState,
        worktreePath: `/${repoId}`
      })
      return state
    },
    { initialProps: { repoId: 'app', prGenerating: false, hasUncommittedEntries: false } }
  )

  await waitFor(() =>
    expect(result.current.hostedReviewCreation?.defaultBaseRef).toBe('origin/main')
  )
  expect(getHostedReviewCreationEligibility).toHaveBeenCalledTimes(1)

  rerender({ repoId: 'app', prGenerating: true, hasUncommittedEntries: true })
  expect(getHostedReviewCreationEligibility).toHaveBeenCalledTimes(1)

  rerender({ repoId: 'docs', prGenerating: false, hasUncommittedEntries: false })
  await waitFor(() =>
    expect(result.current.hostedReviewCreation?.defaultBaseRef).toBe('origin/release')
  )
  expect(getHostedReviewCreationEligibility).toHaveBeenCalledTimes(2)

  rerender({ repoId: 'app', prGenerating: true, hasUncommittedEntries: false })
  await waitFor(() =>
    expect(result.current.hostedReviewCreation?.defaultBaseRef).toBe('origin/main')
  )
  expect(getHostedReviewCreationEligibility).toHaveBeenCalledTimes(3)

  rerender({ repoId: 'app', prGenerating: true, hasUncommittedEntries: true })
  expect(getHostedReviewCreationEligibility).toHaveBeenCalledTimes(3)
})
