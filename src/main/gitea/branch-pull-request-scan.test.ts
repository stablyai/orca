import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../network/http-client'
import * as repoDefaultBranch from '../source-control/repo-default-branch'
import { getGiteaPullRequestForBranchOrThrow } from './client'
import { forgetGiteaHeadFilterSupport } from './pull-request-head-filter'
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
vi.mock('../../shared/git/refs/git-default-base-ref', () => ({
  resolveDefaultBaseRefViaExec: async () => 'origin/main'
}))

const BRANCH = 'dev/中文-分支'
let serverDefaultBranch: string | undefined

const pull = (number: number, ref: string, state: string, headRepo = 'team/repo') => ({
  number,
  title: 'Review',
  state,
  html_url: `https://gitea.example/team/repo/pulls/${number}`,
  head: { ref, label: ref, repo: { full_name: headRepo } },
  base: { repo: { full_name: 'team/repo', default_branch: serverDefaultBranch } }
})
const unrelated = (count: number, state: string) =>
  Array.from({ length: count }, (_, i) => pull(1000 + i, `other-${i}`, state))

/** Only Forgejo 16+ filters by `head`. Returns the exact-route requests it receives. */
function serve(
  pulls: ReturnType<typeof pull>[],
  exact?: ReturnType<typeof pull>,
  version = '1.25.1'
): string[] {
  const exactRequests: string[] = []
  setMainHttpClient({
    proxySession: () => null,
    fetch: async (input: string | URL) => {
      const url = new URL(input)
      if (url.pathname.endsWith('/version')) {
        return Response.json({ version })
      }
      if (url.pathname.includes('/pulls/')) {
        exactRequests.push(url.pathname)
        return exact
          ? Response.json(exact)
          : Response.json({ message: 'not found', url: url.href }, { status: 404 })
      }
      const state = url.searchParams.get('state')
      const head = version.startsWith('16.') ? url.searchParams.get('head') : null
      const limit = Number(url.searchParams.get('limit'))
      const start = (Number(url.searchParams.get('page') ?? 1) - 1) * limit
      return Response.json(
        pulls
          .filter((listed) => state !== 'open' || listed.state === 'open')
          .filter((listed) => !head || listed.head.ref === head)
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
  serverDefaultBranch = undefined
  getReviewBranchSource.mockRejectedValue(new Error('no push source'))
})

afterEach(() => {
  _resetGiteaPullRequestScanCache()
  forgetGiteaHeadFilterSupport()
  setMainHttpClient(null)
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

it.each([{ active: true }, {}, { creationBaseBranch: 'main' }])(
  'finds an open PR older than the capped scan (%o)',
  async (options) => {
    serve([...unrelated(320, 'closed'), pull(42, BRANCH, 'open')])
    await expect(lookup(options)).resolves.toMatchObject({ number: 42 })
  }
)

it.each([BRANCH, 'main'])(
  'prefers an open PR past the scan cap over recent closed history on %s',
  async (branch) => {
    serve([pull(5, branch, 'closed'), ...unrelated(249, 'closed'), pull(42, branch, 'open')])
    await expect(lookup({ active: true }, branch)).resolves.toMatchObject({
      number: 42,
      state: 'open'
    })
  }
)

it('leaves a closed match undecided when the open scan is also capped', async () => {
  serve([pull(5, BRANCH, 'closed'), ...unrelated(250, 'open'), pull(42, BRANCH, 'open')])
  await expect(lookup({ active: true })).rejects.toThrow('scan is incomplete')
})

it('finds the exact open PR before creation when both scans are capped', async () => {
  const open = pull(42, BRANCH, 'open')
  serve([pull(5, BRANCH, 'closed'), ...unrelated(250, 'open'), open], open)
  await expect(lookup({ creationBaseBranch: 'main' })).resolves.toMatchObject({
    number: 42,
    state: 'open'
  })
})

it('reports no PR for the selected branch only after the exact lookup misses too', async () => {
  const exactRequests = serve(unrelated(320, 'closed'))
  await expect(lookup({ active: true })).resolves.toBeNull()
  expect(exactRequests).toEqual([
    `/api/v1/repos/team/repo/pulls/main/${encodeURIComponent(`team:${BRANCH}`)}`
  ])

  serve(unrelated(320, 'closed'), pull(77, BRANCH, 'closed'))
  await expect(lookup({ active: true })).resolves.toMatchObject({ number: 77 })
})

it('stays undecided without a verified open PR when both scans are capped', async () => {
  const pulls = [...unrelated(320, 'open'), pull(42, BRANCH, 'open')]
  serve(pulls, pull(7, BRANCH, 'closed'))
  await expect(lookup({ active: true })).rejects.toThrow('scan is incomplete')
  await expect(lookup({ creationBaseBranch: 'main' })).rejects.toThrow('scan is incomplete')
  serve(pulls, pull(42, BRANCH, 'open', 'stranger/repo'))
  await expect(lookup({ creationBaseBranch: 'main' })).rejects.toThrow('scan is incomplete')
  serve(pulls)
  await expect(lookup({ creationBaseBranch: 'main' })).rejects.toThrow('scan is incomplete')
})

it('leaves background branches undecided without a request for each of them', async () => {
  const exactRequests = serve(unrelated(320, 'closed'))
  for (const branch of ['one', 'two', 'three']) {
    await expect(lookup({}, branch)).rejects.toThrow('scan is incomplete')
  }
  expect(exactRequests).toEqual([])
})

it('takes the default branch from the server, and never reports no PR without one', async () => {
  vi.spyOn(repoDefaultBranch, 'getRepoDefaultBranchName').mockResolvedValue(null)
  serve(unrelated(320, 'closed'), pull(77, BRANCH, 'closed'))
  await expect(lookup({ active: true })).rejects.toThrow('scan is incomplete')

  _resetGiteaPullRequestScanCache()
  serverDefaultBranch = 'trunk'
  const exactRequests = serve(unrelated(320, 'closed'), pull(77, BRANCH, 'closed'))
  await expect(lookup({ active: true })).resolves.toMatchObject({ number: 77 })
  expect(exactRequests).toEqual([
    `/api/v1/repos/team/repo/pulls/trunk/${encodeURIComponent(`team:${BRANCH}`)}`
  ])
})

it('does not take an older open fork PR for the branch while its push source is unknown', async () => {
  serve([...unrelated(320, 'closed'), pull(42, BRANCH, 'open', 'stranger/repo')])
  await expect(lookup({ active: true })).rejects.toThrow('scan is incomplete')
  await expect(lookup({})).rejects.toThrow('scan is incomplete')
  await expect(lookup({ creationBaseBranch: 'main' })).resolves.toBeNull()

  getReviewBranchSource.mockResolvedValue({ urls: ['git@gitea.example:stranger/repo.git'] })
  await expect(lookup({ active: true })).resolves.toMatchObject({ number: 42 })
})

it.each([0, 5])(
  'leaves a filtered fork PR undecided while the push source is unknown (%i closed ones)',
  async (closedCount) => {
    const closed = Array.from({ length: closedCount }, (_, i) =>
      pull(30 + i, BRANCH, 'closed', 'stranger/repo')
    )
    const pulls = [
      ...unrelated(320, 'closed'),
      pull(42, BRANCH, 'open', 'stranger/repo'),
      ...closed
    ]
    serve(pulls, undefined, '16.0.1+gitea-1.22.0')
    await expect(lookup({ active: true })).rejects.toThrow('scan is incomplete')
    await expect(lookup({})).rejects.toThrow('scan is incomplete')
    await expect(lookup({ creationBaseBranch: 'main' })).resolves.toBeNull()

    getReviewBranchSource.mockResolvedValue({ urls: ['git@gitea.example:stranger/repo.git'] })
    await expect(lookup({ active: true })).resolves.toMatchObject({ number: 42 })
  }
)
