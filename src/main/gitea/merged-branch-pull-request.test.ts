import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../network/http-client'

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
const LONG_MERGED_COMMITS = [
  ...Array.from({ length: 500 }, (_, i) => i.toString(16).padStart(40, '0')),
  OLD_EARLIER_COMMIT,
  OLD_HEAD
]

type ListedPullRequest = {
  number: number
  merged?: boolean
  closed?: boolean
  head: { ref: string; label?: string; sha?: string }
}

function serve(
  listed: ListedPullRequest[],
  commits: (string | { sha: string; parents: { sha: string }[] })[],
  pageCap = 50
): string[] {
  invalidateGiteaPullRequestScanForRepo({
    host: 'gitea.example',
    owner: 'team',
    repo: 'repo',
    apiBaseUrl: 'https://gitea.example/api/v1',
    webBaseUrl: 'https://gitea.example/team/repo',
    explicitHttpRemote: true
  })
  const commitsRequests: string[] = []
  setMainHttpClient({
    proxySession: () => null,
    fetch: async (input) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith('/pulls')) {
        const page = Number(url.searchParams.get('page') ?? 1)
        const limit = Number(url.searchParams.get('limit'))
        return Response.json(
          listed
            .slice((page - 1) * limit, page * limit)
            .map(({ number, closed = false, merged = !closed, head }) => ({
              number,
              title: 'Work on this branch name',
              state: merged || closed ? 'closed' : 'open',
              merged,
              html_url: `https://gitea.example/team/repo/pulls/${number}`,
              head,
              base: { ref: 'main' }
            }))
        )
      }
      if (url.pathname.endsWith('/commits')) {
        commitsRequests.push(url.pathname)
        const page = Number(url.searchParams.get('page'))
        const limit = Math.min(pageCap, Number(url.searchParams.get('limit')))
        return Response.json(
          commits
            .slice((page - 1) * limit, page * limit)
            .map((commit) => (typeof commit === 'string' ? { sha: commit } : commit)),
          page * limit < commits.length
            ? { headers: { Link: `<${url.origin}>; rel="next"` } }
            : undefined
        )
      }
      return Response.json({ state: 'success', statuses: [] })
    }
  })
  return commitsRequests
}

function serveMergedPullRequest(number: number): string[] {
  return serve(
    [{ number, head: { ref: 'feature', sha: OLD_HEAD } }],
    [OLD_EARLIER_COMMIT, OLD_HEAD]
  )
}

beforeEach(() => {
  // With a token set, the read does not start this machine's login shell, which would outlive the file.
  vi.stubEnv('ORCA_GITEA_TOKEN', 'fixture-token')
  headIsEquivalent.mockResolvedValue(false)
})

afterEach(() => {
  setMainHttpClient(null)
  vi.unstubAllEnvs()
  vi.clearAllMocks()
})

it('ignores a merged PR from an earlier use of the branch name', async () => {
  serveMergedPullRequest(7)
  readHead.mockResolvedValue(NEW_HEAD)

  expect(await getGiteaPullRequestForBranchOrThrow('/repo', 'feature')).toBeNull()
})

it('ignores a stale merge found in a list that hits the scan limit', async () => {
  serve(
    [
      { number: 1, head: { ref: 'feature', sha: OLD_HEAD } },
      ...Array.from({ length: 299 }, (_, i) => ({ number: 300 + i, head: { ref: 'unrelated' } }))
    ],
    [OLD_EARLIER_COMMIT, OLD_HEAD]
  )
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

it('keeps a merged PR when HEAD is beyond the commit scan limit', async () => {
  serve([{ number: 17, head: { ref: 'feature', sha: OLD_HEAD } }], LONG_MERGED_COMMITS)
  readHead.mockResolvedValue(OLD_EARLIER_COMMIT)

  expect(await getGiteaPullRequestForBranchOrThrow('/repo', 'feature')).toMatchObject({
    number: 17,
    state: 'merged'
  })
})

it('ignores a reused-branch merged PR whose listed head is the live branch tip', async () => {
  // Forgejo and older Gitea list the branch's live tip while the head branch exists.
  serve([{ number: 10, head: { ref: 'feature', sha: NEW_HEAD } }], [OLD_EARLIER_COMMIT, OLD_HEAD])
  readHead.mockResolvedValue(NEW_HEAD)

  expect(await getGiteaPullRequestForBranchOrThrow('/repo', 'feature')).toBeNull()
  expect(headIsEquivalent).not.toHaveBeenCalled()
})

it.each([
  { number: 18, pageCap: 50 },
  { number: 19, pageCap: 1 }
])(
  'keeps an equivalent rebase after the live branch moves (server page cap $pageCap)',
  async ({ number, pageCap }) => {
    const sideCommit = 'd'.repeat(40)
    serve(
      [{ number, head: { ref: 'feature', sha: NEW_HEAD } }],
      [
        OLD_EARLIER_COMMIT,
        { sha: OLD_HEAD, parents: [{ sha: OLD_EARLIER_COMMIT }, { sha: sideCommit }] },
        sideCommit
      ],
      pageCap
    )
    readHead.mockResolvedValue('e'.repeat(40))
    headIsEquivalent.mockImplementation(async ({ reviewHeadOid }) => reviewHeadOid === OLD_HEAD)

    expect(await getGiteaPullRequestForBranchOrThrow('/repo', 'feature')).toMatchObject({
      number,
      state: 'merged'
    })
  }
)

it('trusts the listed head of a merged PR whose head branch was deleted', async () => {
  const commitsRequests = serve(
    [{ number: 11, head: { ref: 'refs/pull/11/head', label: 'feature', sha: OLD_HEAD } }],
    [OLD_EARLIER_COMMIT, OLD_HEAD]
  )
  readHead.mockResolvedValue(OLD_HEAD)

  expect(await getGiteaPullRequestForBranchOrThrow('/repo', 'feature')).toMatchObject({
    number: 11,
    state: 'merged'
  })
  expect(commitsRequests).toEqual([])
})

it('reads a merged PR commit list once while the live branch tip moves', async () => {
  readHead.mockResolvedValue(NEW_HEAD)
  const firstRequests = serve(
    [{ number: 12, head: { ref: 'feature', sha: NEW_HEAD } }],
    [OLD_EARLIER_COMMIT, OLD_HEAD]
  )
  expect(await getGiteaPullRequestForBranchOrThrow('/repo', 'feature')).toBeNull()
  const secondRequests = serve(
    [{ number: 12, head: { ref: 'feature', sha: 'd'.repeat(40) } }],
    [OLD_EARLIER_COMMIT, OLD_HEAD]
  )
  expect(await getGiteaPullRequestForBranchOrThrow('/repo', 'feature')).toBeNull()

  expect([...firstRequests, ...secondRequests]).toHaveLength(1)
})

it.each([undefined, 'main'])(
  'returns the open PR when a large merged PR sorts first (creation base %s)',
  async (creationBaseBranch) => {
    serve(
      [
        { number: 13, head: { ref: 'feature', sha: OLD_HEAD } },
        { number: 14, merged: false, head: { ref: 'feature', sha: NEW_HEAD } }
      ],
      LONG_MERGED_COMMITS
    )
    readHead.mockResolvedValue(NEW_HEAD)

    expect(
      await getGiteaPullRequestForBranchOrThrow('/repo', 'feature', null, null, {
        creationBaseBranch
      })
    ).toMatchObject({
      number: 14,
      state: 'open'
    })
  }
)

it('reads the commits of a merged PR listed without a head sha', async () => {
  serve([{ number: 15, head: { ref: 'feature' } }], [OLD_EARLIER_COMMIT, OLD_HEAD])
  readHead.mockResolvedValue(OLD_EARLIER_COMMIT)

  expect(await getGiteaPullRequestForBranchOrThrow('/repo', 'feature')).toMatchObject({
    number: 15,
    state: 'merged'
  })
})

it('retries an unproven rebase once its short retention ends', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  serve(
    [{ number: 16, head: { ref: 'refs/pull/16/head', label: 'feature', sha: OLD_HEAD } }],
    [OLD_HEAD]
  )
  readHead.mockResolvedValue(NEW_HEAD)
  const lookup = () => getGiteaPullRequestForBranchOrThrow('/repo', 'feature')

  expect(await lookup()).toBeNull()
  headIsEquivalent.mockResolvedValue(true)
  expect(await lookup()).toBeNull()
  vi.setSystemTime(Date.now() + 5 * 60_000)
  expect(await lookup()).toMatchObject({ number: 16, state: 'merged' })
  vi.useRealTimers()
})

it('judges only the latest use of a long-lived branch, whatever the listing order', async () => {
  const currentHead = 'f'.repeat(40)
  const merged = Array.from({ length: 40 }, (_, i) => ({
    number: 100 + i,
    head: { ref: 'feature', sha: currentHead }
  }))
  readHead.mockResolvedValue(currentHead)
  const requests = serve(merged, [OLD_HEAD])
  expect(await getGiteaPullRequestForBranchOrThrow('/repo', 'feature')).toBeNull()
  expect(requests).toEqual(['/api/v1/repos/team/repo/pulls/139/commits'])

  serve(
    [
      { number: 200, head: { ref: 'feature', sha: currentHead } },
      { number: 201, head: { ref: 'refs/pull/201/head', label: 'feature', sha: currentHead } }
    ],
    [OLD_HEAD]
  )
  expect(await getGiteaPullRequestForBranchOrThrow('/repo', 'feature')).toMatchObject({
    number: 201,
    state: 'merged'
  })
})

it('shows a PR closed after a merge only once HEAD leaves that merge', async () => {
  const head = { ref: 'feature', sha: OLD_HEAD }
  const requests = serve(
    [
      { number: 21, closed: true, head },
      { number: 20, head },
      { number: 19, closed: true, head }
    ],
    [OLD_EARLIER_COMMIT, OLD_HEAD]
  )
  readHead.mockResolvedValue(OLD_HEAD)
  expect(await getGiteaPullRequestForBranchOrThrow('/repo', 'feature')).toMatchObject({
    number: 20,
    state: 'merged'
  })

  readHead.mockResolvedValue(NEW_HEAD)
  expect(await getGiteaPullRequestForBranchOrThrow('/repo', 'feature')).toMatchObject({
    number: 21,
    state: 'closed'
  })
  expect(requests).toHaveLength(1)
})

it('does not bring back a PR closed before a stale merge', async () => {
  const head = { ref: 'feature', sha: OLD_HEAD }
  serve(
    [
      { number: 22, closed: true, head },
      { number: 23, head }
    ],
    [OLD_EARLIER_COMMIT, OLD_HEAD]
  )
  readHead.mockResolvedValue(NEW_HEAD)

  expect(await getGiteaPullRequestForBranchOrThrow('/repo', 'feature')).toBeNull()
})

it('keeps a merged PR whose commit list is empty', async () => {
  serve([{ number: 24, head: { ref: 'feature', sha: OLD_HEAD } }], [])
  readHead.mockResolvedValue(OLD_HEAD)

  expect(await getGiteaPullRequestForBranchOrThrow('/repo', 'feature')).toMatchObject({
    number: 24,
    state: 'merged'
  })
})

it('falls back to scanning pages when a recently updated closed unmerged PR precedes an open PR', async () => {
  const head = { ref: 'feature', sha: NEW_HEAD }
  serve(
    [
      { number: 30, closed: true, merged: false, head: { ref: 'feature', sha: OLD_HEAD } },
      { number: 31, closed: false, merged: false, head }
    ],
    []
  )
  readHead.mockResolvedValue(NEW_HEAD)

  expect(
    await getGiteaPullRequestForBranchOrThrow('/repo', 'feature', null, null, {
      creationBaseBranch: 'main'
    })
  ).toMatchObject({
    number: 31,
    state: 'open'
  })
})
