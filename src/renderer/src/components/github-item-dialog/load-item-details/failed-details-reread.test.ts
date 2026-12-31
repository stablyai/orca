import { afterEach, expect, it } from 'vitest'
import type { GitHubWorkItemDetails } from '#shared/github/work-items/work-item-types'
import {
  keepOwnPRState,
  invalidateWorkItemDetailsCacheForKey,
  settleWorkItemComment,
  workItemDetailsCache
} from './work-item-details-cache'
import { startWorkItemDetailsFetch } from './work-item-details-fetch-settle'

const KEY = 'pr-7'
const details = {
  item: { type: 'pr', number: 7, state: 'open' },
  body: '',
  comments: []
} as unknown as GitHubWorkItemDetails

const read = (load: () => Promise<GitHubWorkItemDetails | null>) =>
  startWorkItemDetailsFetch(KEY, load).settled
const failedReads = () => workItemDetailsCache.get(KEY)?.failedReads
const ownState = () => workItemDetailsCache.get(KEY)?.ownChange?.state

afterEach(() => workItemDetailsCache.clear())

it('remembers a failed re-read until a read is accepted', async () => {
  await read(async () => details)
  expect(failedReads()).toBeUndefined()

  await read(async () => null)
  expect(failedReads()).toBe(1)

  settleWorkItemComment(KEY, { id: 1, author: 'a', body: '', createdAt: '', url: '' } as never)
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
  keepOwnPRState(KEY, { state: 'closed', updatedAt: new Date().toISOString() })
  invalidateWorkItemDetailsCacheForKey(KEY)
  await read(async () => null)
  await read(() => Promise.reject(new Error('Request timed out')))
  expect(ownState()).toBe('closed')

  await read(async () => details)
  expect(ownState()).toBeUndefined()
})

it('keeps an own change that a read begun before it could not have seen', async () => {
  await read(async () => details)
  const answer = Promise.withResolvers<GitHubWorkItemDetails>()
  const old = read(() => answer.promise)
  keepOwnPRState(KEY, { state: 'closed', updatedAt: new Date(Date.now() + 5).toISOString() })
  answer.resolve(details)
  await old
  expect(ownState()).toBe('closed')
})
