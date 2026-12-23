import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../network/http-client'
import { getGiteaPullRequestForBranchOrThrow } from './client'
import { _resetGiteaPullRequestScanCache } from './pull-request-scan-cache'
import type * as RepositoryRef from './repository-ref'

const { getReviewBranchSource } = vi.hoisted(() => ({ getReviewBranchSource: vi.fn() }))

vi.mock('../github/client/lookup/tracked-upstream-branch', () => ({ getReviewBranchSource }))
vi.mock('./repository-ref', async (importOriginal) => ({
  ...(await importOriginal<typeof RepositoryRef>()),
  getGiteaRepoRef: async () => ({
    owner: 'team',
    repo: 'repo',
    apiBaseUrl: 'https://gitea.example/api/v1'
  })
}))

const review = (number: number, headRepo: string | null, state = 'open') => ({
  number,
  title: 'Review',
  state: state === 'draft' ? 'open' : state === 'merged' ? 'closed' : state,
  merged: state === 'merged',
  draft: state === 'draft',
  html_url: `https://gitea.example/team/repo/pulls/${number}`,
  head: { ref: 'fix', label: 'fix', repo: headRepo === null ? null : { full_name: headRepo } },
  base: { repo: { full_name: 'team/repo' } }
})

// Like a server without the `head` filter, the lookup by head sees only the newest PR.
function servePulls(...pulls: ReturnType<typeof review>[]): void {
  setMainHttpClient({
    fetch: async (input: string | URL) => {
      const url = new URL(input)
      return Response.json(url.searchParams.get('limit') === '1' ? pulls.slice(0, 1) : pulls)
    },
    proxySession: () => null
  })
}

beforeEach(() => {
  vi.stubEnv('ORCA_GITEA_API_BASE_URL', 'https://gitea.example/api/v1')
  getReviewBranchSource.mockResolvedValue({ urls: ['https://gitea.example/team/repo.git'] })
})

afterEach(() => {
  _resetGiteaPullRequestScanCache()
  setMainHttpClient(null)
  vi.unstubAllEnvs()
})

it.each([undefined, 'main'])(
  "ignores a stranger's fork PR with the same branch name (creation base %s)",
  async (creationBaseBranch) => {
    const lookup = () =>
      getGiteaPullRequestForBranchOrThrow('/repo', 'fix', null, null, { creationBaseBranch })

    servePulls(review(9, 'stranger/repo'), review(8, null))
    await expect(lookup()).resolves.toBeNull()

    _resetGiteaPullRequestScanCache()
    servePulls(review(9, 'stranger/repo'), review(8, null), review(3, 'team/repo'))
    await expect(lookup()).resolves.toMatchObject({ number: 3 })
  }
)

it('keeps a fork PR that this branch pushes to or that is linked', async () => {
  servePulls(review(9, 'Me/repo'))
  await expect(getGiteaPullRequestForBranchOrThrow('/repo', 'fix', 9)).resolves.toMatchObject({
    number: 9
  })

  getReviewBranchSource.mockResolvedValue({ urls: ['git@gitea.example:me/repo.git'] })
  await expect(getGiteaPullRequestForBranchOrThrow('/repo', 'fix')).resolves.toMatchObject({
    number: 9
  })
})

it.each([undefined, 'main'])(
  'ignores a PR from a missing fork when this branch pushes to a fork (creation base %s)',
  async (creationBaseBranch) => {
    const lookup = () =>
      getGiteaPullRequestForBranchOrThrow('/repo', 'fix', null, null, { creationBaseBranch })
    getReviewBranchSource.mockResolvedValue({ urls: ['git@gitea.example:me/repo.git'] })

    servePulls(review(8, null))
    await expect(lookup()).resolves.toBeNull()

    _resetGiteaPullRequestScanCache()
    servePulls(review(8, null), review(3, 'me/repo'))
    await expect(lookup()).resolves.toMatchObject({ number: 3 })
  }
)

it('keeps a PR from a missing fork that is linked or whose push source is unreadable', async () => {
  servePulls(review(8, null))
  await expect(getGiteaPullRequestForBranchOrThrow('/repo', 'fix', 8)).resolves.toMatchObject({
    number: 8
  })

  getReviewBranchSource.mockRejectedValue(new Error('no push source'))
  await expect(getGiteaPullRequestForBranchOrThrow('/repo', 'fix')).resolves.toMatchObject({
    number: 8
  })
})

it.each([
  ['closed', 'open'],
  ['merged', 'open'],
  ['closed', 'draft']
])('finds the PR behind a newer %s one when it is %s', async (newer, state) => {
  servePulls(review(9, 'team/repo', newer), review(5, 'team/repo', state))
  await expect(getGiteaPullRequestForBranchOrThrow('/repo', 'fix')).resolves.toMatchObject({
    number: 5,
    state
  })
})

it("finds the own open PR behind a stranger's and a newer own closed one", async () => {
  servePulls(review(9, 'stranger/repo'), review(8, 'team/repo', 'closed'), review(5, 'team/repo'))
  await expect(getGiteaPullRequestForBranchOrThrow('/repo', 'fix')).resolves.toMatchObject({
    number: 5
  })
})

it('keeps the linked closed PR ahead of newer open and closed ones', async () => {
  servePulls(
    review(9, 'team/repo'),
    review(7, 'team/repo', 'closed'),
    review(5, 'team/repo', 'closed')
  )
  await expect(getGiteaPullRequestForBranchOrThrow('/repo', 'fix', 5)).resolves.toMatchObject({
    number: 5
  })
})

it.each(['merged', 'closed'])(
  "keeps the newer %s PR instead of promoting an older stranger's open fork PR when push source is unknown",
  async (state) => {
    getReviewBranchSource.mockRejectedValue(new Error('no push source'))
    servePulls(review(9, 'team/repo', state), review(5, 'stranger/repo', 'open'))
    await expect(getGiteaPullRequestForBranchOrThrow('/repo', 'fix')).resolves.toMatchObject({
      number: 9,
      state
    })
  }
)

it("promotes a proven base-repo open PR instead of a stranger's open fork PR when push source is unknown", async () => {
  getReviewBranchSource.mockRejectedValue(new Error('no push source'))
  servePulls(
    review(9, 'team/repo', 'merged'),
    review(7, 'stranger/repo', 'open'),
    review(5, 'team/repo', 'open')
  )
  await expect(getGiteaPullRequestForBranchOrThrow('/repo', 'fix')).resolves.toMatchObject({
    number: 5,
    state: 'open'
  })
})
