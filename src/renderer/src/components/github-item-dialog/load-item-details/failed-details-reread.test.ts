import { afterEach, expect, it, vi } from 'vitest'
import type { GitHubWorkItemDetails } from '#shared/github/work-items/work-item-types'
import {
  keepOwnPRState,
  invalidateWorkItemDetailsCacheForKey,
  settleWorkItemComment,
  workItemDetailsCache
} from './work-item-details-cache'
import { startWorkItemDetailsFetch } from './work-item-details-fetch-settle'

const KEY = 'pr-7'
const details: GitHubWorkItemDetails = {
  item: {
    id: 'pr-7',
    type: 'pr',
    number: 7,
    title: '',
    state: 'open',
    url: '',
    labels: [],
    updatedAt: '2026-01-01T00:00:00Z',
    author: null
  },
  body: '',
  comments: []
}

const read = (load: () => Promise<GitHubWorkItemDetails | null>) =>
  startWorkItemDetailsFetch(KEY, load).settled
const failedReads = () => workItemDetailsCache.get(KEY)?.failedReads
const ownState = () => workItemDetailsCache.get(KEY)?.ownChange?.state

afterEach(() => {
  vi.useRealTimers()
  workItemDetailsCache.clear()
})

it('remembers a failed re-read until a read is accepted', async () => {
  await read(async () => details)
  expect(failedReads()).toBeUndefined()

  await read(async () => null)
  expect(failedReads()).toBe(1)

  settleWorkItemComment(KEY, {
    id: 1,
    author: 'a',
    authorAvatarUrl: '',
    body: '',
    createdAt: '',
    url: ''
  })
  invalidateWorkItemDetailsCacheForKey(KEY)
  expect(failedReads()).toBe(1)

  const retry = read(() => Promise.reject(new Error('Request timed out')))
  expect(failedReads()).toBe(1)
  await retry
  expect(failedReads()).toBe(2)
  expect(workItemDetailsCache.get(KEY)?.details?.item.state).toBe('open')

  await read(async () => details)
  expect(failedReads()).toBeUndefined()
})

it("keeps the user's own close through failed re-reads until a read is accepted", async () => {
  await read(async () => details)
  keepOwnPRState(KEY, 'closed')
  invalidateWorkItemDetailsCacheForKey(KEY)
  await read(async () => null)
  await read(() => Promise.reject(new Error('Request timed out')))
  expect(ownState()).toBe('closed')

  await read(async () => details)
  expect(ownState()).toBeUndefined()
})

it('goes back to the earlier own change on a refusal, unless a newer read replaced it', async () => {
  vi.useFakeTimers()
  await read(async () => details)
  vi.advanceTimersByTime(1)
  keepOwnPRState(KEY, 'closed')
  vi.advanceTimersByTime(1)
  keepOwnPRState(KEY, 'open')
  keepOwnPRState(KEY, 'closed', true)
  expect(ownState()).toBe('closed')

  const answer = Promise.withResolvers<GitHubWorkItemDetails>()
  const reading = read(() => answer.promise)
  vi.advanceTimersByTime(1)
  keepOwnPRState(KEY, 'open')
  answer.resolve(details)
  await reading
  expect(ownState()).toBe('open')
  keepOwnPRState(KEY, 'closed', true)
  expect(ownState()).toBeUndefined()
})
