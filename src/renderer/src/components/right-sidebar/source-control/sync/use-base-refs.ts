import { useMemo, useState } from 'react'
import type { HostedReviewInfo } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import type { SourceControlWorktreeContext } from '../listing/use-worktree-context'
import {
  reviewSetsSourceControlBaseRef,
  resolveSourceControlBaseRefs,
  resolveSourceControlPickerBaseRef,
  worktreeBaseRefForBranch
} from '../../../../../../shared/source-control/decisions/source-control-base-ref-resolution'
import type { ReviewCompareBase } from './read-branch-compare'
import { useSourceControlBaseRefDefault } from './use-base-ref-default'

export function useSourceControlBaseRefs({
  activeRepoConnectionId,
  activeRepoExecutionHostId,
  activeRepoId,
  activeRepoWorktreeBaseRef,
  activeWorktreeBaseRef,
  activeWorktreeId,
  branchName,
  hostedReview,
  isBranchVisible,
  isFolder,
  remoteStatus,
  settings
}: {
  activeRepoConnectionId: SourceControlWorktreeContext['activeRepoConnectionId']
  activeRepoExecutionHostId: SourceControlWorktreeContext['activeRepoExecutionHostId']
  activeRepoId: string | null
  activeRepoWorktreeBaseRef: string | undefined
  activeWorktreeBaseRef: string | undefined
  activeWorktreeId: string | null
  branchName: string
  hostedReview: HostedReviewInfo | null
  isBranchVisible: boolean
  isFolder: boolean
  remoteStatus: SourceControlWorktreeContext['remoteStatus']
  settings: SourceControlWorktreeContext['settings']
}) {
  const defaultBaseRef = useSourceControlBaseRefDefault({
    activeRepoConnectionId,
    activeRepoExecutionHostId,
    activeRepoId,
    isBranchVisible,
    isFolder
  })

  const normalizedWorktreeBaseRef = worktreeBaseRefForBranch(activeWorktreeBaseRef, branchName)
  const normalizedRepoBaseRef = activeRepoWorktreeBaseRef?.trim() || null
  // A saved base that is skipped still keeps a new pick on this worktree, not on the whole project.
  const baseRefOwnedByWorktree = Boolean(activeWorktreeBaseRef?.trim())
  // The review outranks the repo base, so a base picked here must be saved on the worktree to win.
  const reviewOutranksRepoBase = reviewSetsSourceControlBaseRef({
    worktreeBaseRef: null,
    review: hostedReview
  })
  const pickedBaseRefSavesToWorktree = baseRefOwnedByWorktree || reviewOutranksRepoBase
  const pinnedBaseRef = normalizedWorktreeBaseRef ?? normalizedRepoBaseRef

  // Keep comparison separate from the effectiveBaseRef used for PR/rebase targets.
  const {
    effectiveBaseRef,
    compareBaseRef: preferredCompareBaseRef,
    savedCompareBaseRef,
    reviewSetsBaseRef
  } = resolveSourceControlBaseRefs({
    worktreeBaseRef: normalizedWorktreeBaseRef,
    review: hostedReview,
    repoBaseRef: normalizedRepoBaseRef,
    defaultBaseRef,
    compareAgainstUpstream: settings?.sourceControlCompareAgainstUpstream ?? false,
    upstreamName: remoteStatus?.hasUpstream ? (remoteStatus.upstreamName ?? null) : null
  })
  // Above the memo below: React Compiler treats a later call as able to change the memo's deps.
  const pickerBaseRef = resolveSourceControlPickerBaseRef({
    pinnedBaseRef,
    effectiveBaseRef,
    reviewSetsBaseRef
  })
  // Set only where the review moves the compare off a saved or default base it can fall back to.
  const reviewCompareBaseRef =
    normalizedWorktreeBaseRef === null && preferredCompareBaseRef !== savedCompareBaseRef
      ? preferredCompareBaseRef
      : null
  const reviewBaseKey = `${activeWorktreeId}\0${reviewCompareBaseRef}`
  const [missingReviewBaseKey, setMissingReviewBaseKey] = useState<string | null>(null)
  const reviewCompareBase = useMemo(
    (): ReviewCompareBase | null =>
      reviewCompareBaseRef && savedCompareBaseRef
        ? {
            ref: reviewCompareBaseRef,
            standInRef: savedCompareBaseRef,
            setMissing: (missing) =>
              setMissingReviewBaseKey((current) =>
                missing ? reviewBaseKey : current === reviewBaseKey ? null : current
              )
          }
        : null,
    [reviewBaseKey, reviewCompareBaseRef, savedCompareBaseRef]
  )
  // Rebase fetches its base first, so only the compare needs the review's base to exist locally.
  const compareBaseRef =
    missingReviewBaseKey === reviewBaseKey ? savedCompareBaseRef : preferredCompareBaseRef

  return {
    baseRefOwnedByWorktree,
    compareBaseRef,
    defaultBaseRef,
    effectiveBaseRef,
    normalizedRepoBaseRef,
    normalizedWorktreeBaseRef,
    pickedBaseRefSavesToWorktree,
    pickerBaseRef,
    pinnedBaseRef,
    reviewCompareBase,
    reviewSetsBaseRef,
    // Clearing a saved base moves nothing while the review would set the base again.
    canUsePrimaryBaseRef: !(reviewSetsBaseRef && reviewOutranksRepoBase)
  }
}
