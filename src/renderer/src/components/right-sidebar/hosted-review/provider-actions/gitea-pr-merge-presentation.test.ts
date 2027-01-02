import { describe, expect, it } from 'vitest'
import {
  presentGiteaPRMergeState,
  type GiteaMergeDetails,
  type GiteaReviewState
} from './gitea-pr-merge-presentation'

const REVIEW: GiteaReviewState = { state: 'open', status: 'neutral', mergeable: 'MERGEABLE' }

function details(overrides: Partial<GiteaMergeDetails>): GiteaMergeDetails {
  return {
    state: 'open',
    status: 'success',
    mergeable: 'MERGEABLE',
    review: {
      approvedBy: [],
      changesRequestedBy: [],
      commentCount: 0,
      requestedReviewers: [],
      decision: null
    },
    ...overrides
  }
}

function present(source: GiteaMergeDetails | null) {
  return presentGiteaPRMergeState(source, REVIEW)
}

describe('presentGiteaPRMergeState', () => {
  it('merges only what the server says it would accept right now', () => {
    expect(present(details({ mergeable: 'CONFLICTING' }))).toMatchObject({
      label: 'Conflicts',
      directMergeAvailable: false
    })
    expect(
      present(details({ review: { ...details({}).review, decision: 'changes_requested' } }))
    ).toMatchObject({ label: 'Changes requested', directMergeAvailable: false })
    expect(present(details({ mergeable: 'MERGEABLE', status: 'success' }))).toMatchObject({
      label: 'Able to merge',
      directMergeAvailable: true
    })
  })

  it('prefers the server read over a branch summary that still says mergeable', () => {
    // The branch cache can lag a server that just found a conflict; the merge button must follow the server.
    expect(present(details({ mergeable: 'CONFLICTING' })).directMergeAvailable).toBe(false)
  })

  it('withholds a merge until the server has answered', () => {
    expect(present(null)).toMatchObject({ label: 'Checking', directMergeAvailable: false })
  })

  it('keeps a draft out of the merge path', () => {
    expect(present(details({ state: 'draft' }))).toMatchObject({
      label: 'Draft',
      directMergeAvailable: false
    })
  })

  it('reports checks the server has not finished even when it already allows the merge', () => {
    expect(present(details({ mergeable: 'MERGEABLE', status: 'pending' }))).toMatchObject({
      label: 'Checks pending',
      directMergeAvailable: true
    })
  })

  it('follows a merged or closed server state', () => {
    expect(present(details({ state: 'merged', mergeable: 'UNKNOWN' }))).toMatchObject({
      label: 'Merged',
      directMergeAvailable: false
    })
    expect(present(details({ state: 'closed' }))).toMatchObject({
      label: 'Closed',
      directMergeAvailable: false
    })
  })
})
