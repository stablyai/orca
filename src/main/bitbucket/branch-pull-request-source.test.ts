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

it('excludes failed builds of another branch on the same commit from every status page', async () => {
  const pull = review(3, 'team/repo')
  const source = { ...pull.source, commit: { hash: 'abc123' } }
  const statusPages = [
    [
      { key: 'tests', refname: 'fix', state: 'SUCCESSFUL' },
      { key: 'deploy', refname: 'staging', state: 'FAILED' }
    ],
    [
      { key: 'external', state: 'SUCCESSFUL' },
      { key: 'smoke', refname: 'staging', state: 'FAILED' }
    ]
  ]
  setMainHttpClient({
    fetch: async (input) => {
      const { pathname, searchParams } = new URL(input)
      if (pathname.endsWith('/pullrequests')) {
        return Response.json({ values: [{ ...pull, source }] })
      }
      if (!pathname.endsWith('/commit/abc123/statuses')) {
        return new Response(null, { status: 404 })
      }
      const refname = searchParams.get('refname')
      const page = Number(searchParams.get('page') ?? 1)
      return Response.json({
        values: statusPages[page - 1].filter(
          (status) => !refname || !status.refname || status.refname === refname
        ),
        ...(page < statusPages.length
          ? { next: `https://api.bitbucket.org/2.0/statuses?page=${page + 1}` }
          : {})
      })
    },
    proxySession: () => null
  })

  await expect(lookup()).resolves.toMatchObject({
    headSha: 'abc123',
    status: 'success',
    checksSummary: { state: 'success', total: 2, passed: 2, failed: 0 }
  })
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

it('fetches fork PR build statuses from the source fork repository instead of the target repository', async () => {
  getReviewBranchSource.mockResolvedValue({ urls: ['git@bitbucket.org:contrib/fork.git'] })
  const pull = review(7, 'contrib/fork', 'team/repo')
  const source = { ...pull.source, commit: { hash: 'forksha1' } }
  const requestedPaths: string[] = []
  setMainHttpClient({
    fetch: async (input) => {
      const { pathname } = new URL(input)
      requestedPaths.push(pathname)
      if (pathname.endsWith('/repositories/team/repo/pullrequests')) {
        return Response.json({ values: [{ ...pull, source }] })
      }
      if (pathname.endsWith('/repositories/contrib/fork/commit/forksha1/statuses')) {
        return Response.json({ values: [{ key: 'ci', refname: 'fix', state: 'SUCCESSFUL' }] })
      }
      if (pathname.endsWith('/repositories/team/repo/commit/forksha1/statuses')) {
        return Response.json({ values: [{ key: 'stale', refname: 'fix', state: 'FAILED' }] })
      }
      return new Response(null, { status: 404 })
    },
    proxySession: () => null
  })

  await expect(lookup()).resolves.toMatchObject({
    number: 7,
    headSha: 'forksha1',
    status: 'success',
    checksSummary: { state: 'success', total: 1, passed: 1, failed: 0 }
  })
  expect(requestedPaths).toContain('/2.0/repositories/contrib/fork/commit/forksha1/statuses')
  expect(requestedPaths).not.toContain('/2.0/repositories/team/repo/commit/forksha1/statuses')
})

it.each([
  { source: 'contrib/fork', forkReply: 'not found', statusReads: ['contrib/fork', 'team/repo'] },
  { source: 'contrib/fork', forkReply: 'empty', statusReads: ['contrib/fork', 'team/repo'] },
  { source: null, forkReply: 'not found', statusReads: ['team/repo'] },
  { source: 'Team/Repo', forkReply: 'not found', statusReads: ['team/repo'] }
])(
  'reads destination statuses when source $source has none to read ($forkReply)',
  async ({ source, forkReply, statusReads }) => {
    const pull = review(12, source)
    const reads: string[] = []
    setMainHttpClient({
      fetch: async (input) => {
        const { pathname } = new URL(input)
        if (pathname.endsWith('/pullrequests/12')) {
          return Response.json({ ...pull, source: { ...pull.source, commit: { hash: 'sha12' } } })
        }
        const repo = pathname.match(/repositories\/(.+)\/commit\/sha12\/statuses$/)?.[1] ?? pathname
        reads.push(repo)
        if (repo === 'team/repo') {
          return Response.json({ values: [{ key: 'ci', refname: 'fix', state: 'FAILED' }] })
        }
        return forkReply === 'empty'
          ? Response.json({ values: [] })
          : new Response(null, { status: 404 })
      },
      proxySession: () => null
    })

    await expect(getBitbucketPullRequestForBranch('/repo', 'fix', 12)).resolves.toMatchObject({
      status: 'failure',
      checksSummary: { total: 1, failed: 1 }
    })
    expect(reads).toEqual(statusReads)
  }
)
