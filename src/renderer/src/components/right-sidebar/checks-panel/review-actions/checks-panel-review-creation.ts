import type {
  HostedReviewCreationEligibility,
  HostedReviewLookupOutcome
} from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import type { PRRefreshErrorType } from '../../../../../../shared/github/pull-requests/refresh/pull-request-refresh-types'
import { isHostedReviewCreateEligibilityConfirmable } from '../../../../../../shared/source-control/hosted-review/hosted-review-create-confirmation'
import type { HostedReviewLookupAuthority as ChecksPanelReviewLookup } from '../../../../../../shared/source-control/hosted-review/hosted-review-create-confirmation'
import { useAppStore } from '@/store/index'
import { hostedReviewBaseLabel } from '#shared/source-control/hosted-review/hosted-review-refs'
import { resolveWorktreeGitCopyNow } from '@/lib/workspace/ownership/worktree-git-copy'
import { getRuntimeGitBranchCompare } from '@/runtime/source-control/git/runtime-git-diff-client'
// Share hard-error definitions so composer gating and empty-state copy cannot drift.
import { HARD_REFRESH_ERROR_TYPES } from '../review-state/checks-panel-review-state-model'

const CONFIRMED_ELIGIBILITY_MAX_AGE_MS = 5 * 60_000

let lastCompare: { key: string; isEmpty: Promise<boolean> } | null = null

/** Whether the base already has every commit; rejects when Git cannot tell. Git runs once per HEAD and base. */
export async function readBranchIsEmpty(
  worktreeId: string | null,
  worktreePath: string,
  headOid: string | null,
  baseRef: string,
  mayRunGit: boolean
): Promise<boolean> {
  const base = hostedReviewBaseLabel(baseRef)
  const cached = useAppStore.getState().gitBranchCompareSummaryByWorktree[worktreeId ?? '']
  const cachedBase = cached?.status === 'ready' ? hostedReviewBaseLabel(cached.baseRef) : null
  if (cached?.headOid === headOid && cachedBase === base) {
    return cached.commitsAhead === 0
  }
  const copy = worktreeId && mayRunGit ? resolveWorktreeGitCopyNow(worktreeId) : null
  if (!copy) {
    throw new Error('Branch compare unavailable')
  }
  const key = JSON.stringify([copy.hostId, worktreeId, headOid, base])
  if (lastCompare?.key !== key) {
    const context = { ...copy, target: copy.transport, worktreePath }
    const isEmpty = (async () => {
      // The picker drops the remote's name, so a base never checked out here resolves only through it.
      for (const ref of [baseRef, `refs/remotes/origin/${base}`, `refs/remotes/upstream/${base}`]) {
        const { summary } = await getRuntimeGitBranchCompare(context, ref)
        if (summary.headOid === headOid && ['ready', 'no-merge-base'].includes(summary.status)) {
          return summary.commitsAhead === 0
        }
        if (summary.status !== 'invalid-base') {
          throw new Error(summary.errorMessage ?? 'Branch compare failed')
        }
      }
      throw new Error(`Base ref ${base} could not be resolved in this repository.`)
    })()
    lastCompare = { key, isEmpty }
    isEmpty.catch(() => (lastCompare = null))
  }
  return lastCompare.isEmpty
}

export function isChecksPanelHardRefreshErrorType(errorType: string | undefined): boolean {
  return errorType != null && HARD_REFRESH_ERROR_TYPES.has(errorType as PRRefreshErrorType)
}

export type ChecksPanelConfirmedReadiness = {
  /** This context's last verdict allows Create, even if Git or time has moved on since. */
  confirmable: boolean
  confirmed: boolean
  /** The path is Push & Create rather than plain Create. */
  needsPush: boolean
}

export type ChecksPanelConfirmedReadinessInput = {
  /** The eligibility result's context key equals the panel's current context. */
  contextKeyMatches: boolean
  eligibility: Pick<
    HostedReviewCreationEligibility,
    'canCreate' | 'blockedReason' | 'reviewLookupOutcome'
  > | null
  /** Wall-clock time the eligibility result settled. */
  eligibilityCompletedAt?: number
  /** Wall-clock time the eligibility request that produced the result started. */
  eligibilityRequestStartedAt?: number
  reviewLookup: ChecksPanelReviewLookup
  /** Latest hard-error observation for this context, if any. */
  hardErrorObservedAt?: number
  /** Whether HEAD/branch/upstream/ahead/behind/dirty/base/host still match the eligibility snapshot. */
  gitSnapshotMatches: boolean
  now: number
}

const NOT_CONFIRMED: ChecksPanelConfirmedReadiness = {
  confirmable: false,
  confirmed: false,
  needsPush: false
}

/** Clear sticky errors only after a newer same-context request accepts found/not_found; in-flight retries cannot reenable Create. */
export function isChecksPanelHardErrorCleared(input: ChecksPanelConfirmedReadinessInput): boolean {
  if (input.hardErrorObservedAt === undefined) {
    return true
  }
  const startedAt = input.eligibilityRequestStartedAt
  if (startedAt === undefined || !(startedAt > input.hardErrorObservedAt)) {
    return false
  }
  if (!input.contextKeyMatches) {
    return false
  }
  const outcome: HostedReviewLookupOutcome | undefined = input.eligibility?.reviewLookupOutcome
  return outcome === 'found' || outcome === 'not_found'
}

/** Drop confirmation on any failed context/freshness check; callers pass only hard-error observations. */
export function computeChecksPanelConfirmedReadiness(
  input: ChecksPanelConfirmedReadinessInput
): ChecksPanelConfirmedReadiness {
  const eligibility = input.eligibility
  if (!input.contextKeyMatches) {
    return NOT_CONFIRMED
  }
  // Fold sticky errors into the shared mobile/desktop hard-block floor.
  if (
    !isHostedReviewCreateEligibilityConfirmable({
      eligibility,
      reviewLookup: input.reviewLookup,
      hasHardRefreshError: !isChecksPanelHardErrorCleared(input),
      canPublish: true
    })
  ) {
    return NOT_CONFIRMED
  }
  return {
    confirmable: true,
    confirmed:
      input.eligibilityCompletedAt !== undefined &&
      input.now - input.eligibilityCompletedAt <= CONFIRMED_ELIGIBILITY_MAX_AGE_MS &&
      input.gitSnapshotMatches,
    needsPush:
      eligibility?.blockedReason === 'needs_push' || eligibility?.blockedReason === 'no_upstream'
  }
}
