import { afterEach, describe, expect, it } from 'vitest'
import type {
  GitHubWorkItem,
  GitHubWorkItemDetails
} from '#shared/github/work-items/work-item-types'
import { patchCachedWorkItemBody, workItemDetailsCache } from './work-item-details-cache'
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
