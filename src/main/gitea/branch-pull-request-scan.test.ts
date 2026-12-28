import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../network/http-client'
import { getGiteaPullRequestForBranchOrThrow } from './client'
import { _resetGiteaPullRequestScanCache } from './pull-request-scan-cache'

vi.mock('./repository-ref', () => ({
  getGiteaRepoRef: async () => ({
    owner: 'team',
    repo: 'repo',
    apiBaseUrl: 'https://gitea.example/api/v1'
  })
}))
vi.mock('../source-control/repo-default-branch', () => ({
  getRepoDefaultBranchName: async () => 'main',
  shouldHideNonOpenReviewOnDefaultBranch: async () => false
}))

const BRANCH = 'dev/中文-分支'

const pull = (number: number, ref: string, state: string) => ({
  number,
  title: 'Review',
  state,
  html_url: `https://gitea.example/team/repo/pulls/${number}`,
  head: { ref, label: ref, repo: { full_name: 'team/repo' } },
  base: { repo: { full_name: 'team/repo' } }
})
const unrelated = (count: number, state: string) =>
  Array.from({ length: count }, (_, i) => pull(1000 + i, `other-${i}`, state))

/** Like Gitea 1.25, ignores `head`. Returns the exact-route requests it receives. */
function serve(pulls: ReturnType<typeof pull>[], exact?: ReturnType<typeof pull>): string[] {
  const exactRequests: string[] = []
  setMainHttpClient({
    proxySession: () => null,
    fetch: async (input: string | URL) => {
      const url = new URL(input)
      if (url.pathname.endsWith('/version')) {
        return Response.json({ version: '1.25.1' })
      }
      if (url.pathname.includes('/pulls/')) {
        exactRequests.push(url.pathname)
        return exact
          ? Response.json(exact)
          : Response.json({ message: 'not found', url: url.href }, { status: 404 })
      }
      const state = url.searchParams.get('state')
      const limit = Number(url.searchParams.get('limit'))
      const start = (Number(url.searchParams.get('page') ?? 1) - 1) * limit
      return Response.json(
        pulls
          .filter((listed) => state !== 'open' || listed.state === 'open')
          .slice(start, start + limit)
      )
    }
  })
  return exactRequests
}

const lookup = (options: { active?: boolean; creationBaseBranch?: string }, branch = BRANCH) =>
  getGiteaPullRequestForBranchOrThrow('/repo', branch, null, null, options)

beforeEach(() => {
  vi.stubEnv('ORCA_GITEA_API_BASE_URL', 'https://gitea.example/api/v1')
})

afterEach(() => {
  _resetGiteaPullRequestScanCache()
  setMainHttpClient(null)
  vi.unstubAllEnvs()
})

it.each([{ active: true }, {}, { creationBaseBranch: 'main' }])(
  'finds an open PR older than the capped scan (%o)',
  async (options) => {
    serve([...unrelated(320, 'closed'), pull(42, BRANCH, 'open')])
    await expect(lookup(options)).resolves.toMatchObject({ number: 42 })
  }
)

it('reports no PR for the selected branch only after the exact lookup misses too', async () => {
  const exactRequests = serve(unrelated(320, 'closed'))
  await expect(lookup({ active: true })).resolves.toBeNull()
  expect(exactRequests).toEqual([
    `/api/v1/repos/team/repo/pulls/main/${encodeURIComponent(`team:${BRANCH}`)}`
  ])

  serve(unrelated(320, 'closed'), pull(77, BRANCH, 'closed'))
  await expect(lookup({ active: true })).resolves.toMatchObject({ number: 77 })
})

it('reports neither no PR nor an old closed one while the open scan is capped as well', async () => {
  const pulls = [...unrelated(320, 'open'), pull(42, BRANCH, 'open')]
  serve(pulls, pull(7, BRANCH, 'closed'))
  await expect(lookup({ active: true })).rejects.toThrow('scan is incomplete')
  serve(pulls)
  await expect(lookup({ creationBaseBranch: 'main' })).resolves.toBeNull()
})

it('leaves background branches undecided without a request for each of them', async () => {
  const exactRequests = serve(unrelated(320, 'closed'))
  for (const branch of ['one', 'two', 'three']) {
    await expect(lookup({}, branch)).rejects.toThrow('scan is incomplete')
  }
  expect(exactRequests).toEqual([])
})
