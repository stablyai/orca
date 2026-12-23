// A re-read that lost the description must not replace one already loaded.
import { expect, it } from 'vitest'
import type { GitHubWorkItemDetails } from '../../../../../shared/github/work-items/work-item-types'
import { startWorkItemDetailsFetch } from './work-item-details-fetch-settle'
import { touchWorkItemDetailsCache, workItemDetailsCache } from './work-item-details-cache'

const item: GitHubWorkItemDetails['item'] = {
  id: 'pr-7',
  type: 'pr',
  number: 7,
  title: 'Title',
  state: 'open',
  url: 'https://github.com/acme/project/pull/7',
  labels: [],
  updatedAt: '2026-01-01T00:00:00Z',
  author: 'octocat'
}
const issue: GitHubWorkItemDetails['item'] = { ...item, id: 'issue-7', type: 'issue' }
const moved = { ...item, state: 'merged' as const, updatedAt: '2026-01-02T00:00:00Z' }
const oldComment = { id: 1, author: 'a', authorAvatarUrl: '', body: 'Old', createdAt: '', url: '' }
const newComment = { ...oldComment, id: 2, body: 'New' }
const file = {
  path: 'src/a.ts',
  status: 'modified' as const,
  additions: 1,
  deletions: 0,
  isBinary: false
}
const loaded = { item, body: 'The real text', comments: [oldComment], files: [] }
const unread = {
  item: moved,
  body: '',
  bodyUnavailable: true,
  comments: [oldComment, newComment],
  files: [file]
}

async function settle(shown: GitHubWorkItemDetails | null, read: GitHubWorkItemDetails) {
  const key = 'unread-description'
  touchWorkItemDetailsCache(key, { details: shown, fetchedAt: 0 })
  await startWorkItemDetailsFetch(key, async () => read).settled
  return workItemDetailsCache.get(key)?.details
}

it('shows an unread description on a first open', async () => {
  expect(await settle(null, unread)).toEqual(unread)
})

it('keeps a loaded description and takes the rest of a re-read that lost it', async () => {
  expect(await settle(loaded, unread)).toEqual({
    item: moved,
    body: 'The real text',
    comments: [oldComment, newComment],
    files: [file]
  })
})

it('replaces an unread description once it loads', async () => {
  expect(await settle(unread, loaded)).toEqual(loaded)
})

it.each([
  ['the read is lost with its description', [], [oldComment]],
  ['only its description is lost', [newComment], [newComment]]
])('never blanks loaded issue comments when %s', async (_name, comments, expected) => {
  const shown = { item: issue, body: 'The real text', comments: [oldComment] }
  const read = { item: issue, body: '', bodyUnavailable: true, comments }
  expect(await settle(shown, read)).toEqual({
    item: issue,
    body: 'The real text',
    comments: expected
  })
})
