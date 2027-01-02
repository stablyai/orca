// Guards look-ahead pagination cursor integrity for merged-only filtering and unverified search totalCount suppression.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../network/http-client'

vi.mock('./repository-ref', () => ({
  getGiteaRepoRef: async () => ({
    host: 'gitea.example',
    owner: 'team',
    repo: 'repo',
    apiBaseUrl: 'https://gitea.example/api/v1',
    webBaseUrl: 'https://gitea.example',
    explicitHttpRemote: true
  })
}))
vi.mock('./auth-config', () => ({
  giteaApiBaseUrlForRepo: async () => 'https://gitea.example/api/v1',
  getGiteaAuthConfig: async () => ({ apiBaseUrl: null, token: null }),
  giteaAuthHeadersForBaseUrl: () => ({})
}))

import { listGiteaPullRequests } from './pull-request-list'
import { mapGiteaPrSummary, mapGiteaReviewSummary } from './pull-request-summary'

const json = (body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json', ...headers }
  })

type Row = { number: number; merged?: boolean; title?: string }

function serve(rows: Row[], pageSize = 2): URL[] {
  const calls: URL[] = []
  setMainHttpClient({
    proxySession: () => null,
    fetch: async (input) => {
      const url = new URL(String(input))
      calls.push(url)
      const page = Number(url.searchParams.get('page') ?? 1)
      const limit = Number(url.searchParams.get('limit') ?? pageSize)
      const slice = rows.slice((page - 1) * limit, page * limit)
      return json(
        slice.map(({ number, merged = false, title = `PR ${number}` }) => ({
          number,
          title,
          state: merged ? 'closed' : 'open',
          merged,
          html_url: `https://gitea.example/team/repo/pulls/${number}`,
          user: { login: 'dev' },
          head: { ref: `b${number}`, sha: 'a'.repeat(40) },
          base: { ref: 'main' }
        })),
        { 'x-total-count': String(rows.length) }
      )
    }
  })
  return calls
}

describe('listGiteaPullRequests', () => {
  afterEach(() => {
    setMainHttpClient(null)
    vi.clearAllMocks()
  })

  it('asks the newest closed PRs first and keeps only merged ones, looking past pages without any', async () => {
    const calls = serve([
      { number: 1, merged: false },
      { number: 2, merged: false },
      { number: 3, merged: false },
      { number: 4, merged: false },
      { number: 5, merged: true },
      { number: 6, merged: true }
    ])
    const page = await listGiteaPullRequests({ repoPath: '/repo', state: 'merged', perPage: 2 })
    // Three server pages were read for this one; the next request starts at the fourth.
    expect(page).toMatchObject({ page: 3, hasMore: true, totalCount: null })
    expect(page!.items.map((item) => item.number)).toEqual([5, 6])
    expect(calls[0]!.searchParams.get('state')).toBe('closed')
    expect(calls[0]!.searchParams.get('sort')).toBe('recentclose')
    expect(calls).toHaveLength(3)
  })

  it('continues after the last page a looked-ahead list read instead of repeating it', async () => {
    const calls = serve([
      { number: 1, merged: false },
      { number: 2, merged: false },
      { number: 3, merged: false },
      { number: 4, merged: false },
      { number: 5, merged: true },
      { number: 6, merged: true }
    ])
    const first = await listGiteaPullRequests({ repoPath: '/repo', state: 'merged', perPage: 2 })
    expect(first!.items.map((item) => item.number)).toEqual([5, 6])
    const second = await listGiteaPullRequests({
      repoPath: '/repo',
      state: 'merged',
      perPage: 2,
      page: first!.page + 1
    })
    // The merged page is read once: the last page of the first call is 3, so the next asks for 4.
    expect(calls.map((url) => url.searchParams.get('page'))).toEqual(['1', '2', '3', '4'])
    expect(second).toMatchObject({ items: [], page: 4, hasMore: false })
  })

  it('filters a search over the page and reports no count it cannot vouch for', async () => {
    serve([
      { number: 10, title: 'Add login' },
      { number: 11, title: 'Fix crash' },
      { number: 12, title: 'login retry' }
    ])
    const page = await listGiteaPullRequests({ repoPath: '/repo', state: 'open', query: 'LOGIN' })
    expect(page!.items.map((item) => item.number)).toEqual([10, 12])
    expect(page!.totalCount).toBeNull()
  })

  it('passes an unfiltered page through with the server count', async () => {
    serve([{ number: 1 }, { number: 2 }, { number: 3 }])
    const page = await listGiteaPullRequests({
      repoPath: '/repo',
      state: 'open',
      perPage: 2,
      page: 1
    })
    expect(page).toMatchObject({ hasMore: true, totalCount: 3, page: 1 })
    expect(page!.items.map((item) => item.state)).toEqual(['open', 'open'])
  })

  it('omits headLabel for same-repository PRs and preserves owner:branch for forks', () => {
    const repo = {
      host: 'gitea.example',
      owner: 'team',
      repo: 'repo',
      apiBaseUrl: 'https://gitea.example/api/v1',
      webBaseUrl: 'https://gitea.example',
      explicitHttpRemote: true
    }
    const base = {
      number: 1,
      title: 'Test',
      state: 'open',
      html_url: 'https://gitea.example/team/repo/pulls/1',
      base: { ref: 'main', repo: { full_name: 'team/repo' } }
    }
    expect(
      mapGiteaPrSummary(
        {
          ...base,
          head: { ref: 'feature', label: 'team:feature', repo: { full_name: 'team/repo' } }
        },
        repo
      )?.headLabel
    ).toBeNull()
    expect(
      mapGiteaPrSummary(
        {
          ...base,
          head: { ref: 'feature', label: 'alice:feature', repo: { full_name: 'alice/repo' } }
        },
        repo
      )?.headLabel
    ).toBe('alice:feature')
  })

  it('keeps re-requested reviewers with stale approvals and withholds decision when incomplete', () => {
    const staleApproval = [
      { id: 1, state: 'APPROVED', official: true, stale: true, user: { login: 'alice' } }
    ]
    expect(mapGiteaReviewSummary(staleApproval, ['alice'])).toEqual({
      approvedBy: [],
      changesRequestedBy: [],
      commentCount: 0,
      requestedReviewers: ['alice'],
      decision: 'review_required'
    })
    const activeApproval = [
      { id: 2, state: 'APPROVED', official: true, stale: false, user: { login: 'bob' } }
    ]
    expect(mapGiteaReviewSummary(activeApproval, [], true)).toEqual({
      approvedBy: ['bob'],
      changesRequestedBy: [],
      commentCount: 0,
      requestedReviewers: [],
      decision: null,
      incomplete: true
    })
  })
})
