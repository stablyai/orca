import { useEffect, useState } from 'react'
import {
  getGitHubPRReviewerRows,
  type GitHubPRReviewerRow
} from '../../../../../../shared/github/pull-requests/pr-reviewer-display'
import type { PRCheckDetail } from '../../../../../../shared/github/checks/check-types'
import type { PRReviewDecision } from '../../../../../../shared/github/pull-requests/pull-request-types'
import type { GitHubWorkItemDetails } from '../../../../../../shared/github/work-items/work-item-types'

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

export function derivePullRequestSidebarDetailsState(
  input: SidebarDetailDerivationInput
): PullRequestSidebarDetailStates {
  const {
    isGitHub,
    details,
    detailsLoading,
    detailsError,
    reviewDecision,
    checks,
    gitLabPipelineCheck,
    checksLoaded,
    checksLoading,
    coldChecks,
    checksError,
    commentsCount,
    commentsLoaded,
    commentsLoading,
    coldComments,
    commentsError
  } = input

  const detailsPending = isGitHub && !details && (detailsLoading || !detailsError)
  const changes: SidebarDetailState<SidebarChangesData> = !isGitHub
    ? {
        status: 'loaded',
        data: { changedFiles: null, additions: null, deletions: null },
        empty: true
      }
    : details
      ? {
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
      : detailsError
        ? { status: 'error', message: detailsError }
        : { status: 'loading' }

  const item = details?.item ?? null
  const decision = item?.reviewDecision ?? reviewDecision ?? null
  const rows = item
    ? getGitHubPRReviewerRows({
        reviewDecision: decision,
        reviewRequests: item.reviewRequests,
        latestReviews: item.latestReviews
      })
    : []
  const labels = item?.labels ?? []
  const reviewers: SidebarDetailState<SidebarReviewersData> =
    isGitHub && !details
      ? detailsError
        ? { status: 'error', message: detailsError }
        : { status: 'loading' }
      : {
          status: 'loaded',
          data: { item, decision, rows, labels },
          empty:
            rows.length === 0 &&
            decision !== 'APPROVED' &&
            decision !== 'CHANGES_REQUESTED' &&
            decision !== 'REVIEW_REQUIRED'
        }

  const description: SidebarDetailState<SidebarDescriptionData> = !isGitHub
    ? { status: 'loaded', data: { body: '' }, empty: true }
    : details
      ? {
          status: 'loaded',
          data: { body: details.body, bodyImageUrls: details.bodyImageUrls },
          empty: !details.body.trim()
        }
      : detailsError
        ? { status: 'error', message: detailsError }
        : { status: 'loading' }

  const checkCount = checks.length + (gitLabPipelineCheck ? 1 : 0)
  const checksState: SidebarDetailState<SidebarChecksData> =
    checkCount > 0
      ? { status: 'loaded', data: { count: checkCount }, empty: false }
      : checksError
        ? { status: 'error', message: checksError }
        : !checksLoaded || checksLoading || coldChecks
          ? { status: 'loading' }
          : { status: 'loaded', data: { count: 0 }, empty: true }

  const hasTimeline = (details?.timelineItems?.length ?? 0) > 0
  const hasActivity = commentsCount > 0 || hasTimeline
  const activity: SidebarDetailState<SidebarActivityData> = hasActivity
    ? { status: 'loaded', data: { hasComments: commentsCount > 0, hasTimeline }, empty: false }
    : commentsError
      ? { status: 'error', message: commentsError }
      : !commentsLoaded || commentsLoading || coldComments || detailsPending
        ? { status: 'loading' }
        : isGitHub && !details && detailsError
          ? { status: 'error', message: detailsError }
          : { status: 'loaded', data: { hasComments: false, hasTimeline: false }, empty: true }

  return { changes, reviewers, description, checks: checksState, activity }
}

export function useDelayedSkeleton(loading: boolean, delayMs = 150): boolean {
  const [ready, setReady] = useState(false)
  useEffect(() => {
    if (!loading) {
      return
    }
    const id = window.setTimeout(() => setReady(true), delayMs)
    return () => {
      window.clearTimeout(id)
      setReady(false)
    }
  }, [loading, delayMs])
  return loading && ready
}
