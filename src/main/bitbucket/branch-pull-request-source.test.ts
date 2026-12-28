import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../network/http-client'
import { getBitbucketPullRequestForBranch, getBitbucketPullRequestForBranchOrThrow } from './client'
import type * as RepositoryRef from './repository-ref'

const { getReviewBranchSource } = vi.hoisted(() => ({ getReviewBranchSource: vi.fn() }))

vi.mock('../github/client/lookup/tracked-upstream-branch', () => ({ getReviewBranchSource }))
vi.mock('./repository-ref', async (importOriginal) => ({
  ...(await importOriginal<typeof RepositoryRef>()),
  getBitbucketRepoRef: async () => ({ workspace: 'team', repoSlug: 'repo' })
}))

const review = (id: number, sourceRepo: string | null, baseRepo = 'team/repo', state = 'OPEN') => ({
  id,
  title: 'Review',
  state,
  links: { html: { href: `https://bitbucket.org/team/repo/pull-requests/${id}` } },
  source: {
    branch: { name: 'fix' },
    repository: sourceRepo === null ? null : { full_name: sourceRepo }
  },
  destination: { branch: { name: 'main' }, repository: { full_name: baseRepo } }
})

// Newest first. Like Bitbucket, `=` is case-sensitive and `~` is a case-insensitive substring match.
function servePulls(...pulls: ReturnType<typeof review>[]): void {
  setMainHttpClient({
    fetch: async (input: string | URL) => {
      const url = new URL(input)
      const query = url.searchParams.get('q') ?? ''
      const clauses = [...query.matchAll(/source\.repository\.full_name (=|~) "([^"]+)"/g)]
      const openOnly = query.split(' AND ').includes('state = "OPEN"')
      const values = pulls.filter((pull) => {
        const name = pull.source.repository?.full_name ?? ''
        if (openOnly && pull.state !== 'OPEN') {
          return false
        }
        return (
          clauses.length === 0 ||
          clauses.some(([, op, value]) =>
            op === '=' ? name === value : name.toLowerCase().includes(value.toLowerCase())
          )
        )
      })
      return Response.json({ values: values.slice(0, Number(url.searchParams.get('pagelen'))) })
    },
    proxySession: () => null
  })
}

const lookup = () => getBitbucketPullRequestForBranchOrThrow('/repo', 'fix')

beforeEach(() => {
  vi.stubEnv('ORCA_BITBUCKET_ACCESS_TOKEN', 'test-token')
  getReviewBranchSource.mockResolvedValue({ urls: ['git@bitbucket.org:team/repo.git'] })
})

afterEach(() => {
  setMainHttpClient(null)
  vi.unstubAllEnvs()
})

it.each(['stranger/repo', null])(
  "ignores another fork's PR with the same branch name (source %s)",
  async (sourceRepo) => {
    servePulls(review(9, sourceRepo))
    await expect(lookup()).resolves.toBeNull()

    servePulls(review(9, sourceRepo), review(3, 'team/repo'))
    await expect(lookup()).resolves.toMatchObject({ number: 3 })
  }
)

it("does not fall through to an older stranger's open fork PR behind a newer MERGED PR when push source is unknown", async () => {
  getReviewBranchSource.mockRejectedValue(new Error('no push source'))
  servePulls(review(9, 'team/repo', 'team/repo', 'MERGED'), review(5, 'stranger/repo', 'team/repo'))
  await expect(lookup()).resolves.toBeNull()
})

it.each(['OPEN', 'DECLINED'])(
  "never takes a fork's %s PR for the branch while its push source is unknown",
  async (state) => {
    getReviewBranchSource.mockRejectedValue(new Error('no push source'))
    servePulls(review(9, 'stranger/repo', 'team/repo', state))
    await expect(lookup()).rejects.toThrow('Cannot establish the branch review source')
    await expect(getBitbucketPullRequestForBranch('/repo', 'fix')).resolves.toBeNull()

    servePulls(review(9, 'stranger/repo', 'team/repo', state), review(3, 'team/repo'))
    await expect(lookup()).resolves.toMatchObject({ number: 3 })
  }
)
