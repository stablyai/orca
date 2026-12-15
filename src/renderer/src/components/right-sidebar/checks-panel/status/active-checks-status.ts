import { selectWorktreesByRepo } from '../../../../store/workspaces/catalog/workspace-record-fields'
import { getProviderChecksOutcome } from '../../../../../../shared/source-control/checks/provider-check-summary'
import type { AppState } from '../../../../store/types'
import { getIndexedRepoMap } from '../../../../store/repos/repository-catalog-index'
import { getIndexedWorktreeMap } from '../../../../store/slices/worktrees/listing/worktree-catalog-index'
import type { CheckStatus as CoarseCheckStatus } from '../../../../../../shared/github/pull-requests/pull-request-types'
type CheckStatus = CoarseCheckStatus | 'cancelled'
import { getGitHubPRCacheKey } from '../../../../../../shared/github/cache/github-cache-key'
import type {
  HostedReviewProvider,
  HostedReviewState
} from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import { getHostedReviewCacheKey } from '../../../../store/slices/hosted-review/hosted-review-cache-identity'
import { isStaleMergedGitHubReviewForHead } from '../../../../store/slices/hosted-review/hosted-review-cache-state'
import { isGitHubPRSuppressed } from '../../../../../../shared/worktree/hosted-review/github-pr-suppression'
import { resolvePullRequestTabIcon } from '../presentation/pull-request-state-icon'

// Derive input types and cache keys together so a newly read field must also invalidate the cache.
const REQUIRED_INPUT_KEYS = [
  'activeWorktreeId',
  'worktreesByRepo',
  'repos',
  'prCache'
] as const satisfies readonly (keyof AppState)[]
const OPTIONAL_INPUT_KEYS = [
  'settings',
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

export type ActivePullRequestTabState = {
  state: HostedReviewState
  provider: HostedReviewProvider
  checksStatus: CheckStatus | null
}

// The always-mounted sidebar runs this on every store write; cache by input references to avoid rebuilding keys.
let activeTabStateCache: {
  inputs: ActiveChecksStatusInputs
  tabState: ActivePullRequestTabState | null
} | null = null

function hasSameInputs(inputs: ActiveChecksStatusInputs, state: ActiveChecksStatusState): boolean {
  for (const key of ACTIVE_CHECKS_STATUS_INPUT_KEYS) {
    if (inputs[key] !== state[key]) {
      return false
    }
  }
  return true
}

export function getActivePullRequestTabState(
  state: ActiveChecksStatusState
): ActivePullRequestTabState | null {
  const cached = activeTabStateCache
  if (cached && hasSameInputs(cached.inputs, state)) {
    return cached.tabState
  }
  const next = computeActivePullRequestTabState(state)
  const prev = cached?.tabState ?? null
  const tabState =
    prev &&
    next &&
    prev.state === next.state &&
    prev.provider === next.provider &&
    prev.checksStatus === next.checksStatus
      ? prev
      : next
  const inputs = Object.fromEntries(
    ACTIVE_CHECKS_STATUS_INPUT_KEYS.map((key) => [key, state[key]])
  ) as ActiveChecksStatusInputs
  activeTabStateCache = { inputs, tabState }
  return tabState
}

export function getActiveChecksStatus(state: ActiveChecksStatusState): CheckStatus | null {
  return resolvePullRequestTabIcon(getActivePullRequestTabState(state)).statusIndicator
}

function toTabState(
  state: HostedReviewState,
  provider: HostedReviewProvider,
  checksSummary: Parameters<typeof getProviderChecksOutcome>[0],
  status: CoarseCheckStatus
): ActivePullRequestTabState {
  return { state, provider, checksStatus: getProviderChecksOutcome(checksSummary, status) }
}

function computeActivePullRequestTabState(
  state: ActiveChecksStatusState
): ActivePullRequestTabState | null {
  const activeWorktree = state.activeWorktreeId
    ? (getIndexedWorktreeMap(selectWorktreesByRepo(state)).get(state.activeWorktreeId) ?? null)
    : null
  if (!activeWorktree) {
    return null
  }

  const activeRepo = getIndexedRepoMap(state.repos).get(activeWorktree.repoId)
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
    return toTabState(
      hostedReview.state,
      hostedReview.provider,
      hostedReview.checksSummary,
      hostedReview.status
    )
  }
  if (
    (activeWorktree.linkedGitLabMR ?? null) !== null ||
    (activeWorktree.linkedBitbucketPR ?? null) !== null ||
    (activeWorktree.linkedAzureDevOpsPR ?? null) !== null ||
    (activeWorktree.linkedGiteaPR ?? null) !== null
  ) {
    return null
  }
  const prEntry = state.prCache[prCacheKey]
  const branchPR = isStaleMergedGitHubReviewForHead(prEntry, activeWorktree.head)
    ? null
    : (prEntry?.data ?? null)
  const linkedPR = activeWorktree.linkedPR ?? null
  if (
    branchPR &&
    (linkedPR === null || branchPR.number === linkedPR) &&
    !isGitHubPRSuppressed(activeWorktree, branchPR.number)
  ) {
    return toTabState(branchPR.state, 'github', branchPR.checksSummary, branchPR.checksStatus)
  }
  return hostedReview?.provider === 'github' &&
    (linkedPR === null || hostedReview.number === linkedPR) &&
    !isGitHubPRSuppressed(activeWorktree, hostedReview.number)
    ? toTabState(hostedReview.state, 'github', hostedReview.checksSummary, hostedReview.status)
    : null
}
