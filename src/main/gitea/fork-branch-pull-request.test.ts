import { afterEach, beforeEach, expect, it, vi } from 'vitest'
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

const review = (number: number, headRepo: string | null) => ({
  number,
  title: 'Review',
  state: 'open',
  html_url: `https://gitea.example/team/repo/pulls/${number}`,
  head: { ref: 'fix', label: 'fix', repo: headRepo === null ? null : { full_name: headRepo } },
  base: { repo: { full_name: 'team/repo' } }
})

// Like a server without the `head` filter, the lookup by head sees only the newest PR.
function servePulls(...pulls: ReturnType<typeof review>[]): void {
  vi.stubGlobal('fetch', async (input: URL) =>
    Response.json(input.searchParams.get('limit') === '1' ? pulls.slice(0, 1) : pulls)
  )
}

beforeEach(() => {
  vi.stubEnv('ORCA_GITEA_API_BASE_URL', 'https://gitea.example/api/v1')
  getReviewBranchSource.mockResolvedValue({ urls: ['https://gitea.example/team/repo.git'] })
})

afterEach(() => {
  _resetGiteaPullRequestScanCache()
  vi.unstubAllGlobals()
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
