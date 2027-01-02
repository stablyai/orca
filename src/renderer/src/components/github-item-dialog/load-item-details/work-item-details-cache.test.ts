import { afterEach, describe, expect, it } from 'vitest'
import type {
  GitHubWorkItem,
  GitHubWorkItemDetails
} from '#shared/github/work-items/work-item-types'
import { summarizeProviderChecks } from '#shared/source-control/checks/provider-check-summary'
import {
  patchCachedPRChecks,
  patchCachedPRReviewRequests,
  patchCachedWorkItemBody,
  workItemDetailsCache
} from './work-item-details-cache'
import {
  ensureWorkItemDetailsFetch,
  startWorkItemDetailsFetch
} from './work-item-details-fetch-settle'

const KEY = 'repo-1\0/repo\0auto\0pr\x007'

function prDetails(body: string): GitHubWorkItemDetails {
  const item: GitHubWorkItem = {
    id: 'pr:7',
    repoId: 'repo-1',
    type: 'pr',
    number: 7,
    title: 'PR',
    state: 'open',
    url: 'https://github.com/stablyai/orca/pull/7',
    labels: [],
    updatedAt: '2026-01-01T00:00:00Z',
    author: 'octocat'
  }
  return { item, body, comments: [] }
}

describe('patchCachedWorkItemBody', () => {
  afterEach(() => workItemDetailsCache.clear())

  it('keeps a saved PR description when a read started before the save settles after it', async () => {
    await startWorkItemDetailsFetch(KEY, async () => prDetails('old')).settled
    let answerStaleRead = (_details: GitHubWorkItemDetails): void => {}
    const stale = startWorkItemDetailsFetch(
      KEY,
      () => new Promise<GitHubWorkItemDetails>((resolve) => (answerStaleRead = resolve))
    )
    await Promise.resolve()

    patchCachedWorkItemBody(KEY, 'new')
    answerStaleRead(prDetails('old'))
    await stale.settled

    expect(workItemDetailsCache.get(KEY)?.details?.body).toBe('new')
    // The retired read is replaced even though the entry is still within its freshness window.
    ensureWorkItemDetailsFetch(KEY, async () => prDetails('new'))
    expect(workItemDetailsCache.get(KEY)?.pending).toBeDefined()
  })
})

describe('patchCachedPRChecks', () => {
  afterEach(() => workItemDetailsCache.clear())

  it('keeps a refreshed PR state when a read started before the refresh settles after it', async () => {
    const draft = prDetails('body')
    draft.item = { ...draft.item, state: 'draft', headSha: 'head-1' }
    await startWorkItemDetailsFetch(KEY, async () => draft).settled
    let answerStaleRead = (_details: GitHubWorkItemDetails): void => {}
    const stale = startWorkItemDetailsFetch(
      KEY,
      () => new Promise<GitHubWorkItemDetails>((resolve) => (answerStaleRead = resolve))
    )
    await Promise.resolve()

    patchCachedPRChecks(KEY, [], {
      ...draft.item,
      repoId: 'repo-1',
      state: 'open',
      checksSummary: summarizeProviderChecks([])
    })
    answerStaleRead(draft)
    await stale.settled

    expect(workItemDetailsCache.get(KEY)?.details?.item.state).toBe('open')
    ensureWorkItemDetailsFetch(KEY, async () => draft)
    expect(workItemDetailsCache.get(KEY)?.pending).toBeDefined()
  })
})

describe('pull request reviews', () => {
  afterEach(() => workItemDetailsCache.clear())

  const sam = { login: 'sam', name: 'Sam', avatarUrl: '' }
  const approved = (): GitHubWorkItemDetails => {
    const details = prDetails('body')
    return {
      ...details,
      item: {
        ...details.item,
        headSha: 'head-1',
        reviewDecision: 'APPROVED',
        reviewRequests: [],
        latestReviews: [{ login: 'sam', state: 'APPROVED' }]
      }
    }
  }
  const limited = (headSha: string): GitHubWorkItemDetails => {
    const details = prDetails('body')
    return { ...details, item: { ...details.item, headSha, reviewRequests: [] } }
  }
  const reviews = () => {
    const item = workItemDetailsCache.get(KEY)?.details?.item
    return [item?.reviewDecision, item?.latestReviews?.map((review) => review.login)]
  }

  it('keeps an approval when a limited read of the same commit leaves it out', async () => {
    await startWorkItemDetailsFetch(KEY, async () => approved()).settled
    await startWorkItemDetailsFetch(KEY, async () => limited('head-1')).settled
    expect(reviews()).toEqual(['APPROVED', ['sam']])
  })

  it('drops an approval that a full read no longer has, or that is for an older commit', async () => {
    await startWorkItemDetailsFetch(KEY, async () => approved()).settled
    await startWorkItemDetailsFetch(KEY, async () => limited('head-2')).settled
    expect(reviews()).toEqual([undefined, undefined])

    await startWorkItemDetailsFetch(KEY, async () => approved()).settled
    const dismissed = approved()
    dismissed.item = { ...dismissed.item, reviewDecision: null, latestReviews: [] }
    await startWorkItemDetailsFetch(KEY, async () => dismissed).settled
    expect(reviews()).toEqual([null, []])
  })

  it('keeps a just-requested reviewer when a read started before the request lands after it', async () => {
    await startWorkItemDetailsFetch(KEY, async () => approved()).settled
    const reply = Promise.withResolvers<GitHubWorkItemDetails>()
    const stale = startWorkItemDetailsFetch(KEY, () => reply.promise)
    await Promise.resolve()

    patchCachedPRReviewRequests(KEY, [sam])
    reply.resolve(approved())
    await stale.settled

    expect(workItemDetailsCache.get(KEY)?.details?.item.reviewRequests).toEqual([sam])
    ensureWorkItemDetailsFetch(KEY, async () => approved())
    expect(workItemDetailsCache.get(KEY)?.pending).toBeDefined()
  })
})
