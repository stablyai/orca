import { describe, expect, it } from 'vitest'
import type { GitHubWorkItemDetails } from '../../../../../../shared/github/work-items/work-item-types'
import {
  derivePullRequestSidebarDetailsState,
  type SidebarDetailDerivationInput
} from './pull-request-sidebar-detail-state'

const baseInput: SidebarDetailDerivationInput = {
  isGitHub: true,
  details: null,
  detailsLoading: true,
  detailsError: null,
  reviewDecision: null,
  checks: [],
  gitLabPipelineCheck: null,
  checksLoaded: false,
  checksLoading: true,
  coldChecks: true,
  checksError: null,
  commentsCount: 0,
  commentsLoaded: false,
  commentsLoading: true,
  coldComments: true,
  commentsError: null
}

const sampleDetails: GitHubWorkItemDetails = {
  body: 'Adds backoff',
  comments: [],
  timelineItems: [],
  item: {
    id: 'acme/app#482',
    type: 'pr',
    number: 482,
    title: 'Retry worker',
    state: 'open',
    url: 'https://github.com/acme/app/pull/482',
    author: 'dev-one',
    updatedAt: '2026-12-15T12:00:00Z',
    createdAt: '2026-12-15T10:00:00Z',
    changedFiles: 4,
    additions: 120,
    deletions: 18,
    reviewDecision: 'APPROVED',
    latestReviews: [{ login: 'alex-rev', state: 'APPROVED' }],
    reviewRequests: [],
    labels: ['sync']
  }
}

describe('derivePullRequestSidebarDetailsState', () => {
  it('marks every detail loading while fetches are in flight, never empty', () => {
    const res = derivePullRequestSidebarDetailsState(baseInput)
    expect(res.changes.status).toBe('loading')
    expect(res.reviewers.status).toBe('loading')
    expect(res.description.status).toBe('loading')
    expect(res.checks.status).toBe('loading')
    expect(res.activity.status).toBe('loading')
  })

  it('derives empty states only after real loads complete with no data', () => {
    const emptyDetails: GitHubWorkItemDetails = {
      ...sampleDetails,
      body: '   ',
      item: {
        ...sampleDetails.item,
        changedFiles: undefined,
        additions: undefined,
        deletions: undefined,
        reviewDecision: null,
        latestReviews: [],
        reviewRequests: []
      }
    }
    const res = derivePullRequestSidebarDetailsState({
      ...baseInput,
      details: emptyDetails,
      detailsLoading: false,
      checksLoaded: true,
      checksLoading: false,
      coldChecks: false,
      commentsLoaded: true,
      commentsLoading: false,
      coldComments: false
    })
    expect(res.changes).toEqual({
      status: 'loaded',
      data: { changedFiles: null, additions: null, deletions: null },
      empty: true
    })
    expect(res.reviewers).toMatchObject({ status: 'loaded', empty: true })
    expect(res.description).toEqual({
      status: 'loaded',
      data: { body: '   ', bodyImageUrls: undefined },
      empty: true
    })
    expect(res.checks).toEqual({ status: 'loaded', data: { count: 0 }, empty: true })
    expect(res.activity).toEqual({
      status: 'loaded',
      data: { hasComments: false, hasTimeline: false },
      empty: true
    })
  })

  it('derives loaded non-empty data and error states independently per detail', () => {
    const loaded = derivePullRequestSidebarDetailsState({
      ...baseInput,
      details: sampleDetails,
      detailsLoading: false,
      checks: [
        {
          name: 'lint',
          status: 'completed',
          conclusion: 'success',
          url: 'https://github.com/acme/app/runs/1'
        }
      ],
      checksLoaded: true,
      checksLoading: false,
      coldChecks: false,
      commentsCount: 2,
      commentsLoaded: true,
      commentsLoading: false,
      coldComments: false
    })
    expect(loaded.changes).toEqual({
      status: 'loaded',
      data: { changedFiles: 4, additions: 120, deletions: 18 },
      empty: false
    })
    expect(loaded.reviewers).toMatchObject({ status: 'loaded', empty: false })
    expect(loaded.description).toMatchObject({ status: 'loaded', empty: false })
    expect(loaded.checks).toEqual({ status: 'loaded', data: { count: 1 }, empty: false })
    expect(loaded.activity).toEqual({
      status: 'loaded',
      data: { hasComments: true, hasTimeline: false },
      empty: false
    })

    const errored = derivePullRequestSidebarDetailsState({
      ...baseInput,
      detailsLoading: false,
      detailsError: 'network down',
      checksLoaded: true,
      checksLoading: false,
      coldChecks: false,
      checksError: 'checks failed',
      commentsLoaded: true,
      commentsLoading: false,
      coldComments: false,
      commentsError: 'comments failed'
    })
    expect(errored.changes).toEqual({ status: 'error', message: 'network down' })
    expect(errored.reviewers).toEqual({ status: 'error', message: 'network down' })
    expect(errored.description).toEqual({ status: 'error', message: 'network down' })
    expect(errored.checks).toEqual({ status: 'error', message: 'checks failed' })
    expect(errored.activity).toEqual({ status: 'error', message: 'comments failed' })
  })
})
