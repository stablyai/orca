import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../network/http-client'
import {
  getGiteaPullRequestForBranchOrThrow,
  invalidateGiteaPullRequestScanForRepo
} from './client'
import { forgetGiteaHeadFilterSupport } from './pull-request-head-filter'
import { _resetGiteaPullRequestScanCache } from './pull-request-scan-cache'
import type * as RepositoryRef from './repository-ref'

const { repo } = vi.hoisted(() => ({
  repo: {
    host: 'gitea.example',
    owner: 'team',
    repo: 'repo',
    apiBaseUrl: 'https://gitea.example/api/v1',
    webBaseUrl: 'https://gitea.example/team/repo',
    explicitHttpRemote: true
  }
}))

vi.mock('../github/client/lookup/tracked-upstream-branch', () => ({
  getReviewBranchSource: async () => ({
    urls: ['https://gitea.example/team/repo.git', 'https://gitea.example/me/repo.git']
  })
}))
vi.mock('./repository-ref', async (importOriginal) => ({
  ...(await importOriginal<typeof RepositoryRef>()),
  getGiteaRepoRef: async () => repo
}))

const review = (number: number, branch: string, state = 'closed', headRepo = 'team/repo') => ({
  number,
  title: 'Review',
  state,
  html_url: `https://gitea.example/team/repo/pulls/${number}`,
  head: { ref: branch, label: branch, repo: { full_name: headRepo } },
  base: { repo: { full_name: 'team/repo' } }
})

const FORGEJO_16 = '16.0.1+gitea-1.22.0'

type Server = {
  version: string
  /** Gitea's own filter lists only PRs from the base repository. */
  headFilter?: 'all' | 'base-only'
  failsOnHead?: boolean
  beforeAnswer?: () => Promise<void>
}

function serve(pulls: ReturnType<typeof review>[], server: Server): void {
  setMainHttpClient({
    fetch: async (input: string | URL) => {
      const url = new URL(input)
      if (url.pathname.endsWith('/version')) {
        return Response.json({ version: server.version })
      }
      const params = url.searchParams
      const head = params.get('head')
      if (head && server.failsOnHead) {
        return new Response(null, { status: 500 })
      }
      const limit = Number(params.get('limit'))
      const start = (Number(params.get('page') ?? 1) - 1) * limit
      const page = pulls
        .filter((pull) => params.get('state') === 'all' || pull.state === params.get('state'))
        .filter((pull) => !head || !server.headFilter || pull.head.ref === head)
        .filter(
          (pull) =>
            !head ||
            server.headFilter !== 'base-only' ||
            pull.head.repo.full_name === pull.base.repo.full_name
        )
        .slice(start, start + limit)
      await server.beforeAnswer?.()
      return Response.json(page)
    },
    proxySession: () => null
  })
}

const lookup = async (branch: string) =>
  (await getGiteaPullRequestForBranchOrThrow('/repo', branch, null, null, { active: true }))
    ?.number ?? null

beforeEach(() => {
  vi.stubEnv('ORCA_GITEA_API_BASE_URL', repo.apiBaseUrl)
})

afterEach(() => {
  _resetGiteaPullRequestScanCache()
  forgetGiteaHeadFilterSupport()
  setMainHttpClient(null)
  vi.unstubAllEnvs()
})

it.each<Server>([
  { version: FORGEJO_16, headFilter: 'all' },
  { version: FORGEJO_16 },
  { version: FORGEJO_16, failsOnHead: true },
  { version: '15.0.3+gitea-1.22.0' },
  { version: '29.0.0+dev-661-gf2968818eb', headFilter: 'base-only' }
])('finds the same PRs from the server %o', async (server) => {
  serve(
    [
      review(90, 'shared', 'open', 'stranger/repo'),
      review(85, 'from-my-fork', 'open', 'me/repo'),
      review(80, 'done'),
      ...Array.from({ length: 6 }, (_, i) => review(70 - i, 'reused')),
      ...Array.from({ length: 60 }, (_, i) => review(200 + i, `other-${i}`)),
      review(3, 'reused', 'open')
    ],
    server
  )

  const branches = ['shared', 'from-my-fork', 'done', 'reused', 'unpublished']
  expect(await Promise.all(branches.map(lookup))).toEqual([null, 85, 80, 3, null])
})

it('does not keep an empty answer that was read before the PR was created', async () => {
  const asked = Promise.withResolvers<void>()
  const answer = Promise.withResolvers<void>()
  serve([], {
    version: FORGEJO_16,
    headFilter: 'all',
    beforeAnswer: () => {
      asked.resolve()
      return answer.promise
    }
  })
  const early = lookup('feature')
  await asked.promise
  await invalidateGiteaPullRequestScanForRepo(repo)
  answer.resolve()
  await early

  serve([review(7, 'feature', 'open')], { version: FORGEJO_16, headFilter: 'all' })
  expect(await lookup('feature')).toBe(7)
})
