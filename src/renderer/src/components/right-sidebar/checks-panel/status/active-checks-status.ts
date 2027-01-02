import { selectWorktreesByRepo } from '../../../../store/workspaces/catalog/workspace-record-fields'
import { getProviderChecksOutcome } from '#shared/source-control/checks/provider-check-summary'
import type { AppState } from '../../../../store/types'
import { getIndexedRepoMap } from '../../../../store/repos/repository-catalog-index'
import { reviewRepositoryOf } from '@/lib/source-control/review/review-owner'
import { findIndexedWorktreeOwnerForHost } from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import { getIndexedWorktreeMap } from '../../../../store/slices/worktrees/listing/worktree-catalog-index'
import type { CheckStatus as CoarseCheckStatus } from '#shared/github/pull-requests/pull-request-types'
type CheckStatus = CoarseCheckStatus | 'cancelled'
import { getGitHubPRCacheKey } from '#shared/github/cache/github-cache-key'
import { getHostedReviewCacheKey } from '../../../../store/slices/hosted-review/hosted-review-cache-identity'
import { isStaleMergedGitHubReviewForHead } from '../../../../store/slices/hosted-review/hosted-review-cache-state'
import { isGitHubPRSuppressed } from '#shared/worktree/hosted-review/github-pr-suppression'

// Derive input types and cache keys together so a newly read field must also invalidate the cache.
const REQUIRED_INPUT_KEYS = [
  'activeWorktreeId',
  'worktreesByRepo',
  'repos',
  'prCache'
] as const satisfies readonly (keyof AppState)[]
const OPTIONAL_INPUT_KEYS = [
  'settings',
  'activeWorkspaceExecutionHostId',
  'hostedReviewCache'
] as const satisfies readonly (keyof AppState)[]
/** @internal Every store field getActiveChecksStatus may read; the cache invalidates on any of them. */
export const ACTIVE_CHECKS_STATUS_INPUT_KEYS = [
  ...REQUIRED_INPUT_KEYS,
  ...OPTIONAL_INPUT_KEYS
] as const

type ActiveChecksStatusState = Pick<AppState, (typeof REQUIRED_INPUT_KEYS)[number]> &
  Partial<Pick<AppState, (typeof OPTIONAL_INPUT_KEYS)[number]>>
type ActiveChecksStatusInputs = {
  [K in (typeof ACTIVE_CHECKS_STATUS_INPUT_KEYS)[number]]: ActiveChecksStatusState[K]
}

function branchDisplayName(branch: string): string {
  return branch.replace(/^refs\/heads\//, '')
}

// The always-mounted sidebar runs this on every store write; cache by input references to avoid rebuilding keys.
let activeChecksStatusCache: {
  inputs: ActiveChecksStatusInputs
  status: CheckStatus | null
} | null = null

function hasSameInputs(inputs: ActiveChecksStatusInputs, state: ActiveChecksStatusState): boolean {
  for (const key of ACTIVE_CHECKS_STATUS_INPUT_KEYS) {
    if (inputs[key] !== state[key]) {
      return false
    }
  }
  return true
}

export function getActiveChecksStatus(state: ActiveChecksStatusState): CheckStatus | null {
  const cached = activeChecksStatusCache
  if (cached && hasSameInputs(cached.inputs, state)) {
    return cached.status
  }
  const status = computeActiveChecksStatus(state)
  const inputs = Object.fromEntries(
    ACTIVE_CHECKS_STATUS_INPUT_KEYS.map((key) => [key, state[key]])
  ) as ActiveChecksStatusInputs
  activeChecksStatusCache = { inputs, status }
  return status
}

function computeActiveChecksStatus(state: ActiveChecksStatusState): CheckStatus | null {
  const { activeWorktreeId, activeWorkspaceExecutionHostId } = state
  if (!activeWorktreeId) {
    return null
  }
  const worktreesByRepo = selectWorktreesByRepo(state)
  const activeWorktree =
    (activeWorkspaceExecutionHostId
      ? findIndexedWorktreeOwnerForHost(
          worktreesByRepo,
          activeWorktreeId,
          activeWorkspaceExecutionHostId
        )
      : null) ?? getIndexedWorktreeMap(worktreesByRepo).get(activeWorktreeId)
  if (!activeWorktree) {
    return null
  }

  const activeRepo = reviewRepositoryOf(getIndexedRepoMap(state.repos), activeWorktree)
  if (!activeRepo) {
    return null
  }

  const branch = branchDisplayName(activeWorktree.branch)
  if (!branch) {
    return null
  }

  // Repo-ID-scoped refresh keys survive path changes and legacy duplicates.
  const prCacheKey = getGitHubPRCacheKey(
    activeRepo.path,
    activeRepo.id,
    branch,
    state.settings,
    activeRepo.connectionId,
    activeRepo.executionHostId,
    true
  )
  const hostedReviewCacheKey = getHostedReviewCacheKey(
    activeRepo.path,
    branch,
    state.settings,
    activeRepo.id,
    activeRepo.connectionId,
    activeRepo.executionHostId,
    true
  )
  const hostedReviewEntry = state.hostedReviewCache?.[hostedReviewCacheKey]
  const hostedReview = isStaleMergedGitHubReviewForHead(hostedReviewEntry, activeWorktree.head)
    ? null
    : (hostedReviewEntry?.data ?? null)
  if (hostedReview && hostedReview.provider !== 'github') {
    return getProviderChecksOutcome(hostedReview.checksSummary, hostedReview.status)
  }
  if (
    (activeWorktree.linkedGitLabMR ?? null) !== null ||
    (activeWorktree.linkedBitbucketPR ?? null) !== null ||
    (activeWorktree.linkedAzureDevOpsPR ?? null) !== null ||
    (activeWorktree.linkedGiteaPR ?? null) !== null
  ) {
    return null
  }
  const branchPREntry = state.prCache[prCacheKey]
  const branchPR = isStaleMergedGitHubReviewForHead(branchPREntry, activeWorktree.head)
    ? null
    : (branchPREntry?.data ?? null)
  if (branchPR && !isGitHubPRSuppressed(activeWorktree, branchPR.number)) {
    return getProviderChecksOutcome(branchPR.checksSummary, branchPR.checksStatus)
  }
  return hostedReview?.provider === 'github' &&
    !isGitHubPRSuppressed(activeWorktree, hostedReview.number)
    ? getProviderChecksOutcome(hostedReview.checksSummary, hostedReview.status)
    : null
}
