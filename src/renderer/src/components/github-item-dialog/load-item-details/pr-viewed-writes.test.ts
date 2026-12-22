// Whatever crosses the writes, the marks shown must end up being the ones GitHub holds.
import { expect, it } from 'vitest'
import type { GitHubPRFileViewedState } from '../../../../../shared/github/pull-requests/pull-request-types'
import type { GitHubWorkItemDetails } from '../../../../../shared/github/work-items/work-item-types'
import { claimPRViewedWrites, sendPRViewedWrites } from './pr-viewed-writes'
import { touchWorkItemDetailsCache, workItemDetailsCache } from './work-item-details-cache'
import { startWorkItemDetailsFetch } from './work-item-details-fetch-settle'

type Marks = Record<string, GitHubPRFileViewedState>

function detailsWith(marks: Marks): GitHubWorkItemDetails {
  return {
    item: {
      id: 'pr-7',
      type: 'pr',
      number: 7,
      title: 'Title',
      state: 'open',
      url: 'https://github.com/acme/project/pull/7',
      labels: [],
      updatedAt: '2026-01-01T00:00:00Z',
      author: 'octocat'
    },
    body: '',
    comments: [],
    files: Object.entries(marks).map(([path, viewerViewedState]) => ({
      path,
      status: 'modified',
      additions: 1,
      deletions: 0,
      isBinary: false,
      viewerViewedState
    }))
  }
}

/** A loaded pull request, and a GitHub that answers its writes only when the test says so. */
function openPullRequest(cacheKey: string, marks: Marks) {
  const github = { ...marks }
  const sent: string[] = []
  let unanswered: { path: string; answer: (accepted: boolean) => void }[] = []
  touchWorkItemDetailsCache(cacheKey, { details: detailsWith(marks), fetchedAt: 0 })
  return {
    github,
    sent,
    shown: () =>
      Object.fromEntries(
        (workItemDetailsCache.get(cacheKey)?.details?.files ?? []).map((file) => [
          file.path,
          file.viewerViewedState
        ])
      ),
    stillWriting: () => Array.from(workItemDetailsCache.get(cacheKey)?.viewed?.paths ?? []),
    clickFolder: async (viewed: boolean) => {
      const claim = claimPRViewedWrites(cacheKey, Object.keys(marks), viewed)
      if (!claim) {
        throw new Error('No files to mark')
      }
      void sendPRViewedWrites(claim, (path, asked) => {
        sent.push(`${asked ? 'mark' : 'unmark'} ${path}`)
        return new Promise((resolve) => {
          unanswered.push({
            path,
            answer: (accepted) => {
              if (accepted) {
                github[path] = asked ? 'VIEWED' : 'UNVIEWED'
              }
              resolve(accepted)
            }
          })
        })
      })
      await new Promise((resolve) => setTimeout(resolve, 0))
    },
    answerWrites: async (refused: string[] = []) => {
      const answering = unanswered
      unanswered = []
      for (const { path, answer } of answering) {
        answer(!refused.includes(path))
      }
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
  }
}

it('undoes only what was already sent when a second click crosses the first', async () => {
  const pr = openPullRequest('second-click', {
    'a.ts': 'UNVIEWED',
    'b.ts': 'UNVIEWED',
    'c.ts': 'UNVIEWED',
    'd.ts': 'DISMISSED',
    'e.ts': 'UNVIEWED'
  })
  const cleared: Marks = {
    'a.ts': 'UNVIEWED',
    'b.ts': 'UNVIEWED',
    'c.ts': 'UNVIEWED',
    'd.ts': 'DISMISSED',
    'e.ts': 'UNVIEWED'
  }

  await pr.clickFolder(true)
  await pr.clickFolder(false)
  expect(pr.shown()).toEqual(cleared)
  expect(pr.stillWriting()).toEqual(['a.ts', 'b.ts', 'c.ts'])

  await pr.answerWrites()
  await pr.answerWrites()
  expect(pr.sent).toEqual([
    'mark a.ts',
    'mark b.ts',
    'mark c.ts',
    'unmark a.ts',
    'unmark b.ts',
    'unmark c.ts'
  ])
  expect(pr.github).toEqual(cleared)
  expect(pr.shown()).toEqual(cleared)
  expect(pr.stillWriting()).toEqual([])
})

it('keeps marks an older re-read missed and takes back only the refused file', async () => {
  const pr = openPullRequest('crossing-read', {
    'a.ts': 'UNVIEWED',
    'b.ts': 'UNVIEWED',
    'c.ts': 'UNVIEWED',
    'd.ts': 'UNVIEWED',
    'e.ts': 'UNVIEWED'
  })
  const marked: Marks = {
    'a.ts': 'VIEWED',
    'b.ts': 'UNVIEWED',
    'c.ts': 'VIEWED',
    'd.ts': 'VIEWED',
    'e.ts': 'VIEWED'
  }

  await pr.clickFolder(true)
  const read = Promise.withResolvers<GitHubWorkItemDetails>()
  const reread = startWorkItemDetailsFetch('crossing-read', () => read.promise)
  const beforeAnyAnswer = detailsWith(pr.github)
  await pr.answerWrites(['b.ts'])
  read.resolve(beforeAnyAnswer)
  await reread.settled
  expect(pr.shown()).toEqual(marked)
  expect(pr.stillWriting()).toEqual(['d.ts', 'e.ts'])

  await pr.answerWrites()
  expect(pr.github).toEqual(marked)
  expect(pr.shown()).toEqual(marked)
  expect(pr.stillWriting()).toEqual([])

  // A push then changes a viewed file, and the next read says so.
  const pushed: Marks = { ...marked, 'a.ts': 'DISMISSED' }
  await startWorkItemDetailsFetch('crossing-read', async () => detailsWith(pushed)).settled
  expect(pr.shown()).toEqual(pushed)
})
