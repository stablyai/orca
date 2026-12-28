import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../network/http-client'

const { defaultBranch, readHead, headIsEquivalent } = vi.hoisted(() => ({
  defaultBranch: vi.fn<() => Promise<string | null>>(),
  readHead: vi.fn(),
  headIsEquivalent: vi.fn()
}))

vi.mock('./repository-ref', () => ({
  getGiteaRepoRef: async () => ({
    host: 'gitea.example',
    owner: 'team',
    repo: 'repo',
    apiBaseUrl: 'https://gitea.example/api/v1',
    webBaseUrl: 'https://gitea.example/team/repo',
    explicitHttpRemote: true
  })
}))
vi.mock('./auth-config', () => ({
  giteaApiBaseUrlForRepo: async () => 'https://gitea.example/api/v1',
  getGiteaAuthConfig: async () => ({ apiBaseUrl: null, token: null }),
  giteaAuthHeadersForBaseUrl: () => ({})
}))
vi.mock('../source-control/repo-default-branch', () => ({
  getRepoDefaultBranchName: defaultBranch,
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

const REPO = {
  host: 'gitea.example',
  owner: 'team',
  repo: 'repo',
  apiBaseUrl: 'https://gitea.example/api/v1',
  webBaseUrl: 'https://gitea.example/team/repo',
  explicitHttpRemote: true
}

const HEAD_SHA = 'a'.repeat(40)
const UNICODE_BRANCH = 'dev/中文-功能-分支'

function makePr(number: number, headRef: string, opts: { state?: string; merged?: boolean } = {}) {
  const merged = opts.merged ?? false
  const state = opts.state ?? (merged ? 'closed' : 'open')
  return {
    number,
    title: `PR ${number}`,
    state,
    merged,
    html_url: `https://gitea.example/team/repo/pulls/${number}`,
    head: { ref: headRef, label: headRef, sha: HEAD_SHA, repo: { full_name: 'team/repo' } },
    base: { ref: 'main', repo: { full_name: 'team/repo' } }
  }
}

function makeClosedPrs(count: number, startNumber = 1000) {
  return Array.from({ length: count }, (_, i) =>
    makePr(startNumber - i, `old/branch-${i}`, { merged: true })
  )
}

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers }
  })
}

function pageResponse(source: ReturnType<typeof makePr>[], url: URL) {
  const page = Number(url.searchParams.get('page') ?? 1)
  const limit = Number(url.searchParams.get('limit') ?? 50)
  const slice = source.slice((page - 1) * limit, page * limit)
  const headers: Record<string, string> =
    page * limit < source.length ? { link: `<${url.origin}>; rel="next"` } : {}
  return jsonResponse(slice, 200, headers)
}

beforeEach(async () => {
  await invalidateGiteaPullRequestScanForRepo(REPO)
  defaultBranch.mockResolvedValue('main')
  readHead.mockResolvedValue(HEAD_SHA)
  headIsEquivalent.mockResolvedValue(false)
})

afterEach(() => {
  setMainHttpClient(null)
  vi.clearAllMocks()
})

it('returns null instead of throwing scan incomplete for a non-ASCII branch with no PR in a large repo', async () => {
  const allPrs = makeClosedPrs(320)
  const requests: string[] = []
  setMainHttpClient({
    proxySession: () => null,
    fetch: async (input) => {
      const url = new URL(String(input))
      requests.push(`${url.pathname}${url.search}`)
      if (url.pathname.endsWith('/pulls')) {
        const state = url.searchParams.get('state')
        return pageResponse(state === 'open' ? [] : allPrs, url)
      }
      if (url.pathname.includes('/pulls/main/')) {
        expect(url.pathname).toBe(
          `/api/v1/repos/team/repo/pulls/main/${encodeURIComponent(`team:${UNICODE_BRANCH}`)}`
        )
        return jsonResponse({ message: 'pull request not found', url: url.toString() }, 404)
      }
      return jsonResponse({ state: 'success', statuses: [] })
    }
  })

  expect(await getGiteaPullRequestForBranchOrThrow('/repo', UNICODE_BRANCH)).toBeNull()
  expect(requests.some((req) => req.includes('state=open'))).toBe(true)
  expect(requests.some((req) => req.includes('/pulls/main/'))).toBe(true)
})

it('finds an older open PR via the open scan when recent closed PRs fill the capped all scan', async () => {
  const closedPrs = makeClosedPrs(320)
  const openPr = makePr(42, UNICODE_BRANCH)
  setMainHttpClient({
    proxySession: () => null,
    fetch: async (input) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith('/pulls')) {
        const state = url.searchParams.get('state')
        // Gitea 1.25 ignores the `head` query parameter and returns the unfiltered list.
        return pageResponse(state === 'open' ? [openPr] : closedPrs, url)
      }
      return jsonResponse({ state: 'success', statuses: [] })
    }
  })

  expect(await getGiteaPullRequestForBranchOrThrow('/repo', UNICODE_BRANCH)).toMatchObject({
    number: 42,
    state: 'open'
  })
})

it('finds an older merged PR via the exact route with an encoded non-ASCII branch name', async () => {
  const closedPrs = makeClosedPrs(320)
  const mergedPr = makePr(77, UNICODE_BRANCH, { merged: true })
  setMainHttpClient({
    proxySession: () => null,
    fetch: async (input) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith('/pulls')) {
        const state = url.searchParams.get('state')
        return pageResponse(state === 'open' ? [] : closedPrs, url)
      }
      if (
        url.pathname ===
        `/api/v1/repos/team/repo/pulls/main/${encodeURIComponent(`team:${UNICODE_BRANCH}`)}`
      ) {
        return jsonResponse(mergedPr)
      }
      if (url.pathname.endsWith('/commits')) {
        return jsonResponse([{ sha: HEAD_SHA }])
      }
      return jsonResponse({ state: 'success', statuses: [] })
    }
  })

  expect(await getGiteaPullRequestForBranchOrThrow('/repo', UNICODE_BRANCH)).toMatchObject({
    number: 77,
    state: 'merged'
  })
})

it('still throws when the repository pulls API fails on a large repo', async () => {
  const closedPrs = makeClosedPrs(320)
  setMainHttpClient({
    proxySession: () => null,
    fetch: async (input) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith('/pulls')) {
        if (url.searchParams.get('state') === 'open') {
          return jsonResponse({ message: 'internal error' }, 500)
        }
        return pageResponse(closedPrs, url)
      }
      return jsonResponse({ state: 'success', statuses: [] })
    }
  })

  await expect(getGiteaPullRequestForBranchOrThrow('/repo', UNICODE_BRANCH)).rejects.toThrow(
    'HTTP 500'
  )
})

it('returns null when the default branch is unavailable and open scan completes with no match', async () => {
  const closedPrs = makeClosedPrs(320)
  defaultBranch.mockResolvedValue(null)
  setMainHttpClient({
    proxySession: () => null,
    fetch: async (input) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith('/pulls')) {
        const state = url.searchParams.get('state')
        return pageResponse(state === 'open' ? [] : closedPrs, url)
      }
      return jsonResponse({ state: 'success', statuses: [] })
    }
  })

  expect(await getGiteaPullRequestForBranchOrThrow('/repo', UNICODE_BRANCH)).toBeNull()
})

it('invalidates cached open scan results for the repository', async () => {
  const closedPrs = makeClosedPrs(320)
  let openList: ReturnType<typeof makePr>[] = []
  setMainHttpClient({
    proxySession: () => null,
    fetch: async (input) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith('/pulls')) {
        const state = url.searchParams.get('state')
        return pageResponse(state === 'open' ? openList : closedPrs, url)
      }
      if (url.pathname.includes('/pulls/main/')) {
        return jsonResponse({ message: 'not found', url: url.toString() }, 404)
      }
      return jsonResponse({ state: 'success', statuses: [] })
    }
  })

  expect(await getGiteaPullRequestForBranchOrThrow('/repo', UNICODE_BRANCH)).toBeNull()

  openList = [makePr(88, UNICODE_BRANCH)]
  await invalidateGiteaPullRequestScanForRepo(REPO)

  expect(await getGiteaPullRequestForBranchOrThrow('/repo', UNICODE_BRANCH)).toMatchObject({
    number: 88,
    state: 'open'
  })
})

it('still finds an open PR outside the capped scan during creation lookup when a stale merged PR is inside it', async () => {
  const staleMerged = makePr(12, UNICODE_BRANCH, { merged: true })
  const openPr = makePr(99, UNICODE_BRANCH)
  const closedPrs = [staleMerged, ...makeClosedPrs(320)]
  readHead.mockResolvedValue('b'.repeat(40))
  setMainHttpClient({
    proxySession: () => null,
    fetch: async (input) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith('/version')) {
        return jsonResponse({ version: '1.25.1' })
      }
      if (url.pathname.endsWith('/pulls')) {
        if (url.searchParams.get('limit') === '1') {
          return jsonResponse([staleMerged])
        }
        const state = url.searchParams.get('state')
        return pageResponse(state === 'open' ? [openPr] : closedPrs, url)
      }
      if (url.pathname.endsWith('/commits')) {
        return jsonResponse([{ sha: HEAD_SHA }])
      }
      return jsonResponse({ state: 'success', statuses: [] })
    }
  })

  expect(
    await getGiteaPullRequestForBranchOrThrow('/repo', UNICODE_BRANCH, null, null, {
      creationBaseBranch: 'main'
    })
  ).toMatchObject({
    number: 99,
    state: 'open'
  })
})
