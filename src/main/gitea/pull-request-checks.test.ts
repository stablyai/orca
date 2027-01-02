// Guards check/Actions parser and pagination regressions: context dedupe, incomplete-page flags, and wrapped workflow_runs replies.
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

import { getGiteaPullRequestChecks } from './pull-request-checks'

const HEAD = 'a'.repeat(40)

type Handler = (url: URL) => Response | Promise<Response> | undefined

const json = (body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json', ...headers }
  })
const notFound = () => new Response('', { status: 404 })
const serverError = () => new Response('boom', { status: 500 })

function serve(routes: Record<string, Handler>): string[] {
  const calls: string[] = []
  setMainHttpClient({
    proxySession: () => null,
    fetch: async (input) => {
      const url = new URL(String(input))
      calls.push(`${url.pathname}${url.search}`)
      const handler = Object.entries(routes).find(([suffix]) => url.pathname.endsWith(suffix))?.[1]
      return (await handler?.(url)) ?? notFound()
    }
  })
  return calls
}

function statusRows(count: number, from = 0) {
  return Array.from({ length: count }, (_, i) => ({
    id: from + i + 1,
    context: `ci/${from + i}`,
    status: 'success',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:01:00Z'
  }))
}

const STATUSES = `/commits/${HEAD}/statuses`
const RUNS = '/actions/runs'
const TASKS = '/actions/tasks'

describe('getGiteaPullRequestChecks', () => {
  afterEach(() => {
    setMainHttpClient(null)
    vi.clearAllMocks()
  })

  it('reads every statuses page and keeps only the latest row of each context', async () => {
    serve({
      [STATUSES]: (url) =>
        Number(url.searchParams.get('page')) === 1
          ? json(
              [
                { id: 9, context: 'build', status: 'success', created_at: 't1', updated_at: 't2' },
                { id: 4, context: 'build', status: 'failure' }
              ],
              { link: '<https://gitea.example/statuses?page=2>; rel="next"' }
            )
          : json([{ id: 2, context: 'lint', status: 'pending' }]),
      [RUNS]: () => json([])
    })
    const result = (await getGiteaPullRequestChecks({
      repoPath: '/repo',
      number: 7,
      headSha: HEAD
    }))!
    expect(result.checks.map((check) => [check.name, check.status, check.conclusion])).toEqual([
      ['build', 'completed', 'success'],
      ['lint', 'queued', 'pending']
    ])
    expect(result).toMatchObject({ incomplete: false, status: 'pending', headSha: HEAD })
    expect(result.summary).toMatchObject({ total: 2, passed: 1, pending: 1, failed: 0 })
  })

  it('flags a failed later statuses page as incomplete rather than hiding its checks', async () => {
    serve({
      [STATUSES]: (url) =>
        Number(url.searchParams.get('page')) === 1 ? json(statusRows(50)) : serverError(),
      [RUNS]: () => json([])
    })
    const result = (await getGiteaPullRequestChecks({
      repoPath: '/repo',
      number: 7,
      headSha: HEAD
    }))!
    expect(result.checks).toHaveLength(50)
    expect(result.incomplete).toBe(true)
  })

  it('reads the PR for its head when the caller names none', async () => {
    const calls = serve({
      '/pulls/7': () => json({ number: 7, title: 'x', html_url: 'u', head: { sha: HEAD } }),
      [STATUSES]: () => json([]),
      [RUNS]: () => json([])
    })
    const result = (await getGiteaPullRequestChecks({ repoPath: '/repo', number: 7 }))!
    expect(result.headSha).toBe(HEAD)
    expect(calls[0]).toContain('/pulls/7')
  })

  it('falls back to the task list when the runs listing does not exist', async () => {
    const calls = serve({
      [STATUSES]: () => json([]),
      [RUNS]: notFound,
      [TASKS]: (url) =>
        json({
          total_count: 2,
          workflow_runs:
            Number(url.searchParams.get('page')) === 1
              ? [
                  { id: 1, name: 'CI', run_number: 3, status: 'failure', head_sha: 'f'.repeat(40) },
                  {
                    id: 2,
                    name: 'CI',
                    run_number: 4,
                    status: 'success',
                    head_sha: HEAD,
                    display_title: 'fix'
                  }
                ]
              : []
        })
    })
    const result = (await getGiteaPullRequestChecks({
      repoPath: '/repo',
      number: 7,
      headSha: HEAD
    }))!
    expect(result.checks).toEqual([
      expect.objectContaining({
        kind: 'action',
        name: 'CI #4',
        status: 'completed',
        conclusion: 'success',
        url: 'https://gitea.example/team/repo/actions/runs/4'
      })
    ])
    expect(result).toMatchObject({
      actionsUnavailable: false,
      incomplete: false,
      status: 'success'
    })
    expect(calls.some((call) => call.includes(TASKS))).toBe(true)
  })

  it('reports Actions unavailable when neither listing exists', async () => {
    serve({ [STATUSES]: () => json([]), [RUNS]: notFound, [TASKS]: notFound })
    const result = (await getGiteaPullRequestChecks({
      repoPath: '/repo',
      number: 7,
      headSha: HEAD
    }))!
    expect(result).toMatchObject({ actionsUnavailable: true, incomplete: false, checks: [] })
  })

  it('maps a workflow run and flags a failed later runs page', async () => {
    const full = Array.from({ length: 50 }, (_, i) => ({
      id: i + 1,
      path: '.gitea/workflows/ci.yml',
      run_number: i + 1,
      status: 'completed',
      conclusion: 'success',
      html_url: 'https://gitea.example/team/repo/actions/runs/1',
      started_at: 't1',
      completed_at: 't2'
    }))
    serve({
      [STATUSES]: () => json([]),
      [RUNS]: (url) =>
        Number(url.searchParams.get('page')) === 1
          ? json(
              { total_count: 51, workflow_runs: full },
              { link: '<https://gitea.example/next>; rel="next"' }
            )
          : serverError()
    })
    const result = (await getGiteaPullRequestChecks({
      repoPath: '/repo',
      number: 7,
      headSha: HEAD
    }))!
    expect(result.checks[0]).toMatchObject({
      kind: 'action',
      name: 'ci #1',
      status: 'completed',
      conclusion: 'success'
    })
    expect(result.incomplete).toBe(true)
  })

  it('reads wrapped workflow_runs and bare array responses cleanly', async () => {
    serve({
      [STATUSES]: () => json([]),
      [RUNS]: () =>
        json({
          total_count: 1,
          workflow_runs: [
            {
              id: 10,
              path: '.gitea/workflows/build.yml',
              run_number: 9,
              status: 'completed',
              conclusion: 'success',
              html_url: 'https://gitea.example/team/repo/actions/runs/9'
            }
          ]
        })
    })
    const wrapped = (await getGiteaPullRequestChecks({
      repoPath: '/repo',
      number: 7,
      headSha: HEAD
    }))!
    expect(wrapped.incomplete).toBe(false)
    expect(wrapped.checks).toEqual([
      expect.objectContaining({ kind: 'action', name: 'build #9', conclusion: 'success' })
    ])

    serve({
      [STATUSES]: () => json([]),
      [RUNS]: () => json({ total_count: 0, workflow_runs: [] })
    })
    const empty = (await getGiteaPullRequestChecks({
      repoPath: '/repo',
      number: 7,
      headSha: HEAD
    }))!
    expect(empty).toMatchObject({ incomplete: false, actionsUnavailable: false, checks: [] })
  })

  it('marks legacy task cutoff incomplete when more pages exist', async () => {
    const otherTasks = (offset: number) =>
      Array.from({ length: 50 }, (_, i) => ({
        id: offset + i + 1,
        name: 'CI',
        run_number: offset + i + 1,
        status: 'failure',
        head_sha: 'f'.repeat(40)
      }))
    serve({
      [STATUSES]: () => json([]),
      [RUNS]: notFound,
      [TASKS]: (url) => {
        const page = Number(url.searchParams.get('page'))
        if (page <= 2) {
          return json(otherTasks((page - 1) * 50), {
            link: `<https://gitea.example/tasks?page=${page + 1}>; rel="next"`
          })
        }
        return json([{ id: 999, name: 'CI', run_number: 999, status: 'failure', head_sha: HEAD }])
      }
    })
    const result = (await getGiteaPullRequestChecks({
      repoPath: '/repo',
      number: 7,
      headSha: HEAD
    }))!
    expect(result.incomplete).toBe(true)
    expect(result.actionsUnavailable).toBe(false)
  })

  it('treats a 403 on a later legacy task page as incomplete rather than unavailable', async () => {
    serve({
      [STATUSES]: () => json([]),
      [RUNS]: notFound,
      [TASKS]: (url) =>
        Number(url.searchParams.get('page')) === 1
          ? json(
              [
                {
                  id: 2,
                  name: 'CI',
                  run_number: 4,
                  status: 'success',
                  head_sha: HEAD
                }
              ],
              { link: '<https://gitea.example/tasks?page=2>; rel="next"' }
            )
          : new Response('forbidden', { status: 403 })
    })
    const result = (await getGiteaPullRequestChecks({
      repoPath: '/repo',
      number: 7,
      headSha: HEAD
    }))!
    expect(result.incomplete).toBe(true)
    expect(result.actionsUnavailable).toBe(false)
    expect(result.checks).toHaveLength(1)
  })
})
