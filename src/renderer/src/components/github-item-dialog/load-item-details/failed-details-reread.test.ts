import { afterEach, expect, it } from 'vitest'
import type { GitHubWorkItemDetails } from '#shared/github/work-items/work-item-types'
import {
  invalidateWorkItemDetailsCacheForKey,
  settleWorkItemComment,
  workItemDetailsCache
} from '@/lib/work-items/github/work-item-details-cache'
import { startWorkItemDetailsFetch } from '@/lib/work-items/github/work-item-details-fetch-settle'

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

afterEach(() => workItemDetailsCache.clear())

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

  workItemDetailsCache.clear()
  await read(async () => null)
  invalidateWorkItemDetailsCacheForKey(KEY)
  expect(failedReads()).toBe(1)
})
