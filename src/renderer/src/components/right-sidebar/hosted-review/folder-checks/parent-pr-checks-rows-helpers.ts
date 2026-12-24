import type { PRCheckDetail } from '../../../../../../shared/github/checks/check-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { HostedReviewInfo } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import type { getWorktreeCardPrDisplay } from '@/components/sidebar/workspace-card/review/worktree-card-pr-display'
import { getWorktreeGitIdentityDisplay } from '../../../../../../shared/worktree/row-display/git-identity-display'
import { getGitHubRepoCacheKey } from '../../../../../../shared/github/cache/github-cache-key'
import { getHostedReviewCacheKey } from '@/store/slices/hosted-review/hosted-review-cache-identity'
import { prChecksCacheSuffix } from '@/store/github/cache/cache-identity'
import type {
  ParentPrChecksCacheEntry,
  ParentPrChecksRowStatus
} from './parent-pr-checks-row-types'
import type { BuildParentPrChecksRowsArgs } from './parent-pr-checks-row-types'

type ParentPrChecksRowSourceArgs = Omit<BuildParentPrChecksRowsArgs, 'repos'>

export function getReviewLabel(
  review: HostedReviewInfo | null | undefined,
  fallback: ReturnType<typeof getWorktreeCardPrDisplay>
): string | null {
  const provider = review?.provider ?? fallback?.provider
  const number = review?.number ?? fallback?.number
  if (provider === undefined || number === undefined) {
    return null
  }
  return provider === 'gitlab' ? `!${number}` : `#${number}`
}

export function getCheckDetails(
  args: ParentPrChecksRowSourceArgs & { repo: Repo | null },
  review: HostedReviewInfo | null | undefined,
  branch: string | null
): PRCheckDetail[] {
  if (!args.repo || !branch || review?.provider !== 'github') {
    return []
  }
  return getGitHubChecksEntry({ ...args, repo: args.repo }, review)?.data ?? []
}

export function getCheckDetailNames(
  checks: readonly PRCheckDetail[],
  status: ParentPrChecksRowStatus
): string[] {
  const interesting = checks.filter(
    (check) =>
      check.conclusion === 'failure' ||
      check.conclusion === 'timed_out' ||
      (check.conclusion === 'cancelled' && status === 'cancelled') ||
      check.conclusion === 'action_required' ||
      check.conclusion === 'pending' ||
      check.conclusion === null ||
      check.status === 'queued' ||
      check.status === 'in_progress'
  )
  const ordered = [
    ...interesting.filter((check) => check.conclusion === 'action_required'),
    ...interesting.filter((check) => check.conclusion !== 'action_required')
  ]
  return ordered.slice(0, 2).map((check) => check.name)
}

export function getGitHubChecksEntry(
  args: ParentPrChecksRowSourceArgs & { repo: Repo },
  review: HostedReviewInfo
): ParentPrChecksCacheEntry<PRCheckDetail[]> | undefined {
  const prRepo = review.githubRepository ?? null
  const withHead = getGitHubRepoCacheKey(
    args.repo.path,
    args.repo.id,
    prChecksCacheSuffix(review.number, prRepo, review.headSha),
    args.settings,
    args.repo.connectionId,
    args.repo.executionHostId,
    true
  )
  const withoutHead = getGitHubRepoCacheKey(
    args.repo.path,
    args.repo.id,
    prChecksCacheSuffix(review.number, prRepo),
    args.settings,
    args.repo.connectionId,
    args.repo.executionHostId,
    true
  )
  return args.checksCache[withHead] ?? args.checksCache[withoutHead]
}

export function getHostedReviewKey(
  args: ParentPrChecksRowSourceArgs & { repo: Repo },
  branch: string
): string {
  return getHostedReviewCacheKey(
    args.repo.path,
    branch,
    args.settings,
    args.repo.id,
    args.repo.connectionId,
    args.repo.executionHostId,
    true
  )
}

export function getBranchName(worktree: Worktree): string | null {
  const identity = getWorktreeGitIdentityDisplay(worktree)
  return identity?.kind === 'branch' ? identity.branchName : null
}
