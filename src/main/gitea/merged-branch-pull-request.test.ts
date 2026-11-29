import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const { readHead, headIsEquivalent } = vi.hoisted(() => ({
  readHead: vi.fn(),
  headIsEquivalent: vi.fn()
}))

vi.mock('./repository-ref', () => ({
  getGiteaRepoRef: async () => ({
    owner: 'team',
    repo: 'repo',
    apiBaseUrl: 'https://gitea.example/api/v1'
  })
}))
vi.mock('../source-control/repo-default-branch', () => ({
  shouldHideNonOpenReviewOnDefaultBranch: async () => false
}))
vi.mock('../source-control/review-current-head', () => ({ readCurrentReviewHead: readHead }))
vi.mock('../source-control/merged-review-head-equivalence', () => ({
  mergedReviewHeadIsEquivalent: headIsEquivalent
}))

import {
  getGiteaPullRequestForBranchOrThrow,
  invalidateGiteaPullRequestScanForRepo
} from './client'

const OLD_HEAD = 'a'.repeat(40)
const OLD_EARLIER_COMMIT = 'b'.repeat(40)
const NEW_HEAD = 'c'.repeat(40)

function serveMergedPullRequest(number: number): void {
  invalidateGiteaPullRequestScanForRepo({
    host: 'gitea.example',
    owner: 'team',
    repo: 'repo',
    apiBaseUrl: 'https://gitea.example/api/v1',
    webBaseUrl: 'https://gitea.example/team/repo'
  })
  vi.stubGlobal('fetch', async (input: string | URL) => {
    const url = new URL(String(input))
    if (url.pathname.endsWith('/pulls')) {
      return Response.json([
        {
          number,
          title: 'Earlier work on this branch name',
          state: 'closed',
          merged: true,
          html_url: `https://gitea.example/team/repo/pulls/${number}`,
          head: { ref: 'feature', sha: OLD_HEAD },
          base: { ref: 'main' }
        }
      ])
    }
    if (url.pathname.endsWith(`/pulls/${number}/commits`)) {
      return Response.json([{ sha: OLD_EARLIER_COMMIT }, { sha: OLD_HEAD }])
    }
    return Response.json({ state: 'success', statuses: [] })
  })
}

beforeEach(() => {
  headIsEquivalent.mockResolvedValue(false)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

it('ignores a merged PR from an earlier use of the branch name', async () => {
  serveMergedPullRequest(7)
  readHead.mockResolvedValue(NEW_HEAD)

  expect(await getGiteaPullRequestForBranchOrThrow('/repo', 'feature')).toBeNull()
})

it('keeps a merged PR while the checkout HEAD is one of its commits', async () => {
  serveMergedPullRequest(8)
  readHead.mockResolvedValue(OLD_HEAD)
  expect(await getGiteaPullRequestForBranchOrThrow('/repo', 'feature')).toMatchObject({
    number: 8,
    state: 'merged'
  })

  serveMergedPullRequest(9)
  readHead.mockResolvedValue(OLD_EARLIER_COMMIT)
  expect(await getGiteaPullRequestForBranchOrThrow('/repo', 'feature')).toMatchObject({
    number: 9,
    state: 'merged'
  })
})
