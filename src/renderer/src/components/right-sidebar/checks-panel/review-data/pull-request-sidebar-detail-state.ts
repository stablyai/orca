import { translate } from '@/i18n/i18n'
import {
  getGitHubPRReviewerRows,
  type GitHubPRReviewerRow
} from '#shared/github/pull-requests/pr-reviewer-display'
import type { PRCheckDetail } from '#shared/github/checks/check-types'
import type { PRReviewDecision } from '#shared/github/pull-requests/pull-request-types'
import type { GitHubWorkItemDetails } from '#shared/github/work-items/work-item-types'

export type SidebarDetailState<T> =
  | { status: 'loading' }
  | { status: 'loaded'; data: T; empty: boolean }
  | { status: 'error'; message: string }

export type SidebarChangesData = {
  changedFiles: number | null
  additions: number | null
  deletions: number | null
}
export type SidebarReviewersData = {
  item: GitHubWorkItemDetails['item'] | null
  decision: PRReviewDecision | null
  rows: GitHubPRReviewerRow[]
  labels: string[]
}
export type SidebarDescriptionData = { body: string; bodyImageUrls?: Record<string, string> }
export type SidebarChecksData = { count: number }
export type SidebarActivityData = { hasComments: boolean; hasTimeline: boolean }
export type PullRequestSidebarDetailStates = {
  changes: SidebarDetailState<SidebarChangesData>
  reviewers: SidebarDetailState<SidebarReviewersData>
  description: SidebarDetailState<SidebarDescriptionData>
  checks: SidebarDetailState<SidebarChecksData>
  activity: SidebarDetailState<SidebarActivityData>
}

export type SidebarDetailDerivationInput = {
  isGitHub: boolean
  details: GitHubWorkItemDetails | null
  detailsLoading: boolean
  detailsError: string | null
  reviewDecision?: PRReviewDecision | null
  checks: readonly PRCheckDetail[]
  gitLabPipelineCheck: PRCheckDetail | null
  checksLoaded: boolean
  checksLoading: boolean
  coldChecks: boolean
  checksError: string | null
  commentsCount: number
  commentsLoaded: boolean
  commentsLoading: boolean
  coldComments: boolean
  commentsError: string | null
}

function deriveChangesState(
  isGitHub: boolean,
  details: GitHubWorkItemDetails | null,
  detailsError: string | null
): SidebarDetailState<SidebarChangesData> {
  if (!isGitHub) {
    return {
      status: 'loaded',
      data: { changedFiles: null, additions: null, deletions: null },
      empty: true
    }
  }
  if (details) {
    return {
      status: 'loaded',
      data: {
        changedFiles: details.item.changedFiles ?? null,
        additions: details.item.additions ?? null,
        deletions: details.item.deletions ?? null
      },
      empty:
        details.item.changedFiles == null &&
        details.item.additions == null &&
        details.item.deletions == null
    }
  }
  return detailsError ? { status: 'error', message: detailsError } : { status: 'loading' }
}

function deriveReviewersState(
  isGitHub: boolean,
  details: GitHubWorkItemDetails | null,
  detailsError: string | null,
  reviewDecision?: PRReviewDecision | null
): SidebarDetailState<SidebarReviewersData> {
  if (isGitHub && !details) {
    return detailsError ? { status: 'error', message: detailsError } : { status: 'loading' }
  }
  const item = details?.item ?? null
  const decision = item?.reviewDecision ?? reviewDecision ?? null
  const rows = item
    ? getGitHubPRReviewerRows({
        reviewDecision: decision,
        reviewRequests: item.reviewRequests,
        latestReviews: item.latestReviews
      })
    : []
  return {
    status: 'loaded',
    data: { item, decision, rows, labels: item?.labels ?? [] },
    empty:
      rows.length === 0 &&
      decision !== 'APPROVED' &&
      decision !== 'CHANGES_REQUESTED' &&
      decision !== 'REVIEW_REQUIRED'
  }
}

function deriveDescriptionState(
  isGitHub: boolean,
  details: GitHubWorkItemDetails | null,
  detailsError: string | null
): SidebarDetailState<SidebarDescriptionData> {
  if (!isGitHub) {
    return { status: 'loaded', data: { body: '' }, empty: true }
  }
  if (details?.bodyUnavailable) {
    return {
      status: 'error',
      message: translate(
        'auto.components.GitHubItemDialog.unableToLoadDetails',
        'Unable to load details for this GitHub item.'
      )
    }
  }
  if (details) {
    return {
      status: 'loaded',
      data: { body: details.body, bodyImageUrls: details.bodyImageUrls },
      empty: !details.body.trim()
    }
  }
  return detailsError ? { status: 'error', message: detailsError } : { status: 'loading' }
}

function deriveChecksState(
  input: Pick<
    SidebarDetailDerivationInput,
    'checks' | 'gitLabPipelineCheck' | 'checksLoaded' | 'coldChecks' | 'checksError'
  >
): SidebarDetailState<SidebarChecksData> {
  const count = input.checks.length + (input.gitLabPipelineCheck ? 1 : 0)
  if (count > 0) {
    return { status: 'loaded', data: { count }, empty: false }
  }
  if (input.checksError) {
    return { status: 'error', message: input.checksError }
  }
  if (!input.checksLoaded || input.coldChecks) {
    return { status: 'loading' }
  }
  return { status: 'loaded', data: { count: 0 }, empty: true }
}

function deriveActivityState(
  input: Pick<
    SidebarDetailDerivationInput,
    | 'isGitHub'
    | 'details'
    | 'detailsLoading'
    | 'detailsError'
    | 'commentsCount'
    | 'commentsLoaded'
    | 'coldComments'
    | 'commentsError'
  >
): SidebarDetailState<SidebarActivityData> {
  const hasTimeline = (input.details?.timelineItems?.length ?? 0) > 0
  if (input.commentsCount > 0 || hasTimeline) {
    return {
      status: 'loaded',
      data: { hasComments: input.commentsCount > 0, hasTimeline },
      empty: false
    }
  }
  if (input.commentsError) {
    return { status: 'error', message: input.commentsError }
  }
  const detailsPending =
    input.isGitHub && !input.details && (input.detailsLoading || !input.detailsError)
  if (!input.commentsLoaded || input.coldComments || detailsPending) {
    return { status: 'loading' }
  }
  if (input.isGitHub && !input.details && input.detailsError) {
    return { status: 'error', message: input.detailsError }
  }
  return { status: 'loaded', data: { hasComments: false, hasTimeline: false }, empty: true }
}

export function derivePullRequestSidebarDetailsState(
  input: SidebarDetailDerivationInput
): PullRequestSidebarDetailStates {
  return {
    changes: deriveChangesState(input.isGitHub, input.details, input.detailsError),
    reviewers: deriveReviewersState(
      input.isGitHub,
      input.details,
      input.detailsError,
      input.reviewDecision
    ),
    description: deriveDescriptionState(input.isGitHub, input.details, input.detailsError),
    checks: deriveChecksState(input),
    activity: deriveActivityState(input)
  }
}
