import type { GitHubPRRefreshEvent } from '#shared/github/pull-requests/refresh/pull-request-refresh-types'
import type { AppState } from '../../types'
import type { LinkedReviewClearScope } from '../pull-requests/linked-review-clear'
import type { PRRefreshState } from './pr-refresh-state'
import type { WorktreeLookupIndex } from './worktree-refresh'

export type LinkedPRClear = {
  kind: 'diverged' | 'branch-mismatch'
  scope: LinkedReviewClearScope
  linkedPRNumber: number
  branch: string
  requestHeadOid: string | null
}

/** What one refresh event changes, collected over all its aliases before the store is written. */
export type PRRefreshEventDraft = {
  readonly state: AppState
  readonly prRefreshStates: Record<string, PRRefreshState>
  prCache: AppState['prCache']
  hostedReviewCache: AppState['hostedReviewCache']
  worktreeLookupIndex?: WorktreeLookupIndex
  readonly linkedPRClears: LinkedPRClear[]
}

export type PRRefreshOutcomeEvent = Extract<GitHubPRRefreshEvent, { status?: never }>
export type PRRefreshStatusEvent = Exclude<GitHubPRRefreshEvent, PRRefreshOutcomeEvent>
