import type { PRCheckDetail } from '#shared/github/checks/check-types'
import type {
  CheckStatus,
  ProviderCheckSummary,
  PRInfo
} from '#shared/github/pull-requests/pull-request-types'
import type { GitHubRepositoryIdentity } from '#shared/github/repositories/repository-identity'
import type { Repo } from '#shared/repository/repo-types'
import type { Worktree } from '#shared/worktree/types'
import type {
  HostedReviewForBranchReadOutcome,
  HostedReviewInfo
} from '#shared/source-control/hosted-review/hosted-review-contracts'
import type { AppState } from '@/store/types'
import { translate } from '@/i18n/i18n'

export type ParentPrChecksCacheEntry<T> = {
  data: T | null
  fetchedAt: number
  headSha?: string
  linkedReviewHintKey?: string
  branchLookupGitHubPRNumber?: number
  stale?: boolean
  readOutcome?: HostedReviewForBranchReadOutcome
}

export type ParentPrChecksRefreshOutcome =
  | { kind: 'loading' }
  | { kind: 'found'; review: HostedReviewInfo }
  | { kind: 'no-review' }
  | { kind: 'unavailable' }
  | { kind: 'error'; error?: unknown }

export type ParentPrChecksRowStatus =
  | 'notFetched'
  | 'loading'
  | 'noReview'
  | 'linkedDetailsUnavailable'
  | 'refreshError'
  | 'unsupported'
  | 'unavailable'
  | 'cancelled'
  | 'failing'
  | 'pending'
  | 'success'
  | 'draft'
  | 'merged'
  | 'closed'
  | 'conflict'
  | 'neutral'

export type ParentPrChecksGroupKey =
  | 'needsAttention'
  | 'pending'
  | 'merged'
  | 'passing'
  | 'draftOrNoChecks'
  | 'noPr'
  | 'unavailable'

export type ParentPrChecksRow = {
  /** The workspace's host identity; ids repeat across hosts. */
  id: string
  checkDetailsContextKey: string
  worktree: Worktree
  repo: Repo | null
  branch: string | null
  status: ParentPrChecksRowStatus
  group: ParentPrChecksGroupKey
  checkTone: CheckStatus | 'cancelled'
  checksSummary?: ProviderCheckSummary
  title: string
  reviewNumber: number | null
  reviewLabel: string | null
  reviewUrl: string | null
  reviewState: HostedReviewInfo['state'] | null
  reviewStatus: HostedReviewInfo['status'] | null
  provider: HostedReviewInfo['provider'] | null
  githubRepository?: GitHubRepositoryIdentity | null
  summary: string
  detailNames: string[]
  checks: PRCheckDetail[]
  checksRead: boolean
  isRefreshing: boolean
  hasLinkedReview: boolean
}

export type ParentPrChecksSummary = {
  attached: number
  knownReview: number
  failing: number
  pending: number
  passing: number
  noPr: number
  unknown: number
}

export type ParentPrChecksProjection = {
  rows: ParentPrChecksRow[]
  groups: {
    key: ParentPrChecksGroupKey
    label: string
    rows: ParentPrChecksRow[]
  }[]
  summary: ParentPrChecksSummary
}

export type BuildParentPrChecksRowsArgs = {
  worktrees: readonly Worktree[]
  repos: AppState['repos']
  settings: AppState['settings']
  hostedReviewCache: Record<string, ParentPrChecksCacheEntry<HostedReviewInfo>>
  prCache: Record<string, ParentPrChecksCacheEntry<PRInfo>>
  checksCache: Record<string, ParentPrChecksCacheEntry<PRCheckDetail[]>>
  refreshOutcomes?: ReadonlyMap<string, ParentPrChecksRefreshOutcome>
}

export const PARENT_PR_CHECKS_GROUP_LABELS: Record<ParentPrChecksGroupKey, string> = {
  get needsAttention() {
    return translate(
      'auto.components.rightSidebar.parentPrChecks.groups.needsAttention',
      'Needs attention'
    )
  },
  get pending() {
    return translate('auto.components.rightSidebar.parentPrChecks.groups.pending', 'Pending')
  },
  get merged() {
    return translate('auto.components.rightSidebar.parentPrChecks.groups.merged', 'Merged')
  },
  get passing() {
    return translate('auto.components.rightSidebar.parentPrChecks.groups.passing', 'Passing')
  },
  get draftOrNoChecks() {
    return translate(
      'auto.components.rightSidebar.parentPrChecks.groups.draftOrNoChecks',
      'Draft / no checks'
    )
  },
  get noPr() {
    return translate('auto.components.rightSidebar.parentPrChecks.groups.noPr', 'No PR')
  },
  get unavailable() {
    return translate(
      'auto.components.rightSidebar.parentPrChecks.groups.unavailable',
      'Unavailable'
    )
  }
}

export const PARENT_PR_CHECKS_GROUP_ORDER: ParentPrChecksGroupKey[] = [
  'needsAttention',
  'pending',
  'merged',
  'passing',
  'draftOrNoChecks',
  'noPr',
  'unavailable'
]
