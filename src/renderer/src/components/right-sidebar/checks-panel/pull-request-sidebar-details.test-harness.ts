import { useLayoutEffect } from 'react'
import { vi } from 'vitest'
import type { PRInfo } from '#shared/github/pull-requests/pull-request-types'
import type { GitHubWorkItemDetails } from '#shared/github/work-items/work-item-types'
import { subscribeWorkItemDetailsCache } from '@/lib/work-items/github/work-item-details-cache'
import type { ChecksPanelGroups } from './panel/panel-groups'
import { derivePullRequestSidebarDetailsState } from './review-data/pull-request-sidebar-detail-state'
import { usePullRequestSidebarDetails } from './review-data/use-pull-request-sidebar-details'

export const makeDetails = (
  pr: PRInfo,
  body = 'PR description body',
  itemOverrides: Partial<GitHubWorkItemDetails['item']> = {}
): GitHubWorkItemDetails => ({
  body,
  comments: [],
  timelineItems: [],
  headSha: pr.headSha,
  item: {
    id: `${pr.prRepo?.owner ?? 'acme'}/${pr.prRepo?.repo ?? 'app'}#${pr.number}`,
    type: 'pr',
    number: pr.number,
    title: pr.title,
    state: pr.state === 'draft' ? 'open' : pr.state,
    url: pr.url,
    author: 'alex',
    updatedAt: pr.updatedAt ?? '2026-12-16T10:00:00Z',
    createdAt: '2026-12-16T09:00:00Z',
    headSha: pr.headSha,
    prRepo: pr.prRepo,
    labels: [],
    ...itemOverrides
  }
})

export function DetailsSidecar({
  g,
  obs
}: {
  g: ChecksPanelGroups
  obs: { sk: number; details: GitHubWorkItemDetails | null }
}): null {
  const ghPr = g.review.activeReview?.provider === 'github' ? g.review.pr : null
  const d = usePullRequestSidebarDetails(
    g.workspace.repo,
    ghPr,
    g.panel.isPanelVisible,
    g.eligibility.prFetchedAt
  )
  obs.details = d.details
  const derived = derivePullRequestSidebarDetailsState({
    ...g.checksRead,
    ...g.commentsRead,
    isGitHub: Boolean(ghPr && g.workspace.repo),
    details: d.details,
    detailsLoading: d.loading,
    detailsError: d.error,
    reviewDecision: g.review.activeReview?.reviewDecision,
    coldChecks: false,
    commentsCount: g.commentsRead.comments.length,
    coldComments: false
  })
  const showing = Boolean(ghPr) && (derived.description.status === 'loading' || d.loading)
  useLayoutEffect(() => void (obs.sk += Number(showing)), [showing, obs])
  return null
}

export async function countCacheNotifies(fn: () => PromiseLike<unknown>): Promise<number> {
  const onNotify = vi.fn()
  const unsub = subscribeWorkItemDetailsCache(onNotify)
  return Promise.resolve(fn())
    .then(() => onNotify.mock.calls.length)
    .finally(unsub)
}
