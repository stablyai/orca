import { useLayoutEffect } from 'react'
import { vi } from 'vitest'
import { countIo, expectIoAtScale, wrapIo } from '#shared/testing/operation-count.test-support'
import type { Repo } from '#shared/repository/repo-types'
import type { PRInfo } from '#shared/github/pull-requests/pull-request-types'
import type { GitHubWorkItemDetails } from '#shared/github/work-items/work-item-types'
import { subscribeWorkItemDetailsCache } from '@/lib/work-items/github/work-item-details-cache'
import type { ChecksPanelGroups } from './panel/panel-groups'
import { derivePullRequestSidebarDetailsState } from './review-data/pull-request-sidebar-detail-state'
import { usePullRequestSidebarDetails } from './review-data/use-pull-request-sidebar-details'

export const REPO: Repo = {
  id: 'repo-revisit-1',
  path: '/workspace/acme/app',
  displayName: 'app',
  badgeColor: '#000',
  addedAt: 0,
  executionHostId: 'local'
}
export const PR_REPO = { host: 'github.com', owner: 'acme', repo: 'app' }

export const makePR = (number: number, ov?: Partial<PRInfo>): PRInfo => ({
  number,
  title: `PR #${number}`,
  state: 'open',
  url: `https://github.com/acme/app/pull/${number}`,
  checksStatus: 'success',
  updatedAt: '2026-12-16T10:00:00Z',
  mergeable: 'MERGEABLE',
  mergeStateStatus: 'CLEAN',
  headSha: `sha-${number}-v1`,
  prRepo: PR_REPO,
  ...ov
})

export const makeDetails = (pr: PRInfo, body = 'PR description body'): GitHubWorkItemDetails => ({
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
    labels: []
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

export async function checkReads(
  rpc: number,
  run: (size: number, reads: () => number) => Promise<void>
) {
  const io = countIo()
  try {
    await expectIoAtScale(
      () => io.read(),
      (base, size) => run(size, () => io.delta(base).rpc),
      { io, n: 10, ceiling: { fs: 0, rpc, sql: 0 } }
    )
  } finally {
    io.restore()
  }
}

type ReadArgs = { number: number; wakeWslDistro?: boolean }
export function detailsDriver(resolve = (n: number) => makeDetails(makePR(n))) {
  const read = vi.fn(async (args: ReadArgs): Promise<GitHubWorkItemDetails | null> =>
    resolve(args.number)
  )
  const gh = { ...window.api?.gh, workItemDetails: wrapIo('rpc', read) }
  vi.stubGlobal('api', { ...window.api, gh })
  const hold = () => {
    const held = Promise.withResolvers<GitHubWorkItemDetails | null>()
    read.mockReturnValueOnce(held.promise)
    return held
  }
  return { read, hold, wakes: () => read.mock.calls.map(([args]) => args.wakeWslDistro) }
}
