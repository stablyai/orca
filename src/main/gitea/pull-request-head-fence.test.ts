import { afterEach, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../network/http-client'

vi.mock('./repository-ref', () => ({
  getGiteaRepoRef: vi.fn(async () => ({
    owner: 'team',
    repo: 'repo',
    host: 'gitea.example',
    apiBaseUrl: 'https://gitea.example/api/v1'
  }))
}))

vi.mock('./servers/gitea-server-store', () => ({
  getServerForRepo: async () => null,
  getServerTokens: async () => []
}))

import { submitGiteaPullRequestReview } from './pull-request-mutations'
import {
  addGiteaPullRequestReviewComment,
  mergeGiteaPullRequest
} from './pull-request-review-operations'

const VIEWED = 'a'.repeat(40)
const PUSHED = 'b'.repeat(40)
const TARGET = { repoPath: '/repo' }
const HEAD_MOVED =
  'This pull request has new commits since you loaded it. Review them before trying again.'

/** A Gitea whose PR head is `head`; records each write as its path and body. */
function serveGitea(head: string, writeReply: () => Response) {
  vi.stubEnv('ORCA_GITEA_TOKEN', 'fixture-token')
  vi.stubEnv('ORCA_GITEA_API_BASE_URL', 'https://gitea.example')
  const writes: { path: string; body: unknown }[] = []
  setMainHttpClient({
    fetch: async (input: string | URL, init?: RequestInit) => {
      if (init?.method !== 'POST') {
        return Response.json({ number: 7, head: { sha: head } })
      }
      writes.push({ path: new URL(String(input)).pathname, body: JSON.parse(String(init.body)) })
      return writeReply()
    },
    proxySession: () => null
  })
  return writes
}

afterEach(() => {
  setMainHttpClient(null)
  vi.unstubAllEnvs()
})

it.each(['APPROVED', 'REQUEST_CHANGES'] as const)(
  'never submits %s once the head moved past the viewed commit',
  async (event) => {
    const writes = serveGitea(PUSHED, () => Response.json({}))
    const review = { event, body: 'Looks fine', headSha: VIEWED }
    expect(await submitGiteaPullRequestReview(TARGET, 7, review)).toEqual({
      ok: false,
      error: HEAD_MOVED
    })
    expect(writes).toEqual([])
  }
)

it('pins reviews and line comments to the viewed commit', async () => {
  const writes = serveGitea(VIEWED, () => Response.json({}))
  await submitGiteaPullRequestReview(TARGET, 7, { event: 'APPROVED', body: '', headSha: VIEWED })
  await addGiteaPullRequestReviewComment(TARGET, 7, {
    path: 'a.ts',
    line: 3,
    body: 'Why?',
    headSha: VIEWED
  })
  expect(writes).toEqual([
    {
      path: '/api/v1/repos/team/repo/pulls/7/reviews',
      body: { event: 'APPROVED', body: '', commit_id: VIEWED }
    },
    {
      path: '/api/v1/repos/team/repo/pulls/7/reviews',
      body: {
        event: 'COMMENT',
        body: '',
        commit_id: VIEWED,
        comments: [{ path: 'a.ts', body: 'Why?', new_position: 3 }]
      }
    }
  ])
})

it('lets Gitea refuse a merge past the viewed commit, and keeps other conflicts as they are', async () => {
  let message = 'head out of date'
  const writes = serveGitea(PUSHED, () => Response.json({ message }, { status: 409 }))
  const merge = { method: 'squash', headSha: VIEWED } as const
  expect(await mergeGiteaPullRequest(TARGET, 7, merge)).toEqual({ ok: false, error: HEAD_MOVED })
  expect(writes).toEqual([
    {
      path: '/api/v1/repos/team/repo/pulls/7/merge',
      body: { Do: 'squash', head_commit_id: VIEWED }
    }
  ])
  message = 'merge push out of date'
  expect(await mergeGiteaPullRequest(TARGET, 7, merge)).toEqual({ ok: false, error: message })
})
