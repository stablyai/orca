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

const PASSED = { values: [{ key: 'fork-ci', refname: 'fix', state: 'SUCCESSFUL' }] }
const FAILED = { values: [{ key: 'ci', refname: 'fix', state: 'FAILED' }] }
const EMPTY = { values: [] }
const CUT_OFF = { ...PASSED, next: 'not a url' }
const BOTH = ['contrib/fork', 'team/repo']

it.each([
  {
    name: 'a green fork does not hide a failed destination',
    source: 'contrib/fork',
    replies: { 'contrib/fork': PASSED, 'team/repo': FAILED },
    status: 'failure',
    summary: { total: 2, passed: 1, failed: 1 },
    reads: BOTH
  },
  {
    name: 'a green fork counts when the destination has no statuses',
    source: 'contrib/fork',
    replies: { 'contrib/fork': PASSED, 'team/repo': EMPTY },
    status: 'success',
    summary: { total: 1, passed: 1 },
    reads: BOTH
  },
  {
    name: 'a green fork is not success while the destination is unreadable',
    source: 'contrib/fork',
    replies: { 'contrib/fork': PASSED },
    status: 'neutral',
    summary: undefined,
    reads: BOTH
  },
  {
    name: 'a fork list cut off part-way is not success',
    source: 'contrib/fork',
    replies: { 'contrib/fork': CUT_OFF, 'team/repo': PASSED },
    status: 'neutral',
    summary: undefined,
    reads: BOTH
  },
  {
    name: 'an unreadable fork keeps the destination result',
    source: 'contrib/fork',
    replies: { 'team/repo': PASSED },
    status: 'success',
    summary: { total: 1, passed: 1 },
    reads: BOTH
  },
  {
    name: 'a deleted fork reads only the destination',
    source: null,
    replies: { 'team/repo': FAILED },
    status: 'failure',
    summary: { total: 1, failed: 1 },
    reads: ['team/repo']
  },
  {
    name: 'a same-repository source in other letter case is read once',
    source: 'Team/Repo',
    replies: { 'team/repo': FAILED },
    status: 'failure',
    summary: { total: 1, failed: 1 },
    reads: ['team/repo']
  }
])('build statuses: $name', async ({ source, replies, status, summary, reads }) => {
  const pull = review(12, source)
  const bodies = new Map<string, object>(Object.entries(replies))
  const requested: string[] = []
  setMainHttpClient({
    fetch: async (input) => {
      const { pathname } = new URL(input)
      if (pathname.endsWith('/pullrequests/12')) {
        return Response.json({ ...pull, source: { ...pull.source, commit: { hash: 'sha12' } } })
      }
      const repo = pathname.match(/repositories\/(.+)\/commit\/sha12\/statuses$/)?.[1] ?? pathname
      requested.push(repo)
      const body = bodies.get(repo)
      return body ? Response.json(body) : new Response(null, { status: 404 })
    },
    proxySession: () => null
  })

  const result = await getBitbucketPullRequestForBranch('/repo', 'fix', 12)
  expect(result?.status).toBe(status)
  if (summary) {
    expect(result?.checksSummary).toMatchObject(summary)
  } else {
    expect(result?.checksSummary).toBeUndefined()
  }
  expect(requested.sort()).toEqual(reads)
})
