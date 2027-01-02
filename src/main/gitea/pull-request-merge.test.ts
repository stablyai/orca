// Guards merge safety: refusing stale expectedHeadSha before POST and returning structured refusals on pre-check failures.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../network/http-client'

const invalidateScan = vi.hoisted(() => vi.fn(async () => undefined))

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
vi.mock('./client', () => ({
  invalidateGiteaPullRequestScanForRepo: invalidateScan
}))

import { giteaMergeRefusal, mergeGiteaPullRequest } from './pull-request-merge'

const OLD_HEAD = 'a'.repeat(40)
const NEW_HEAD = 'b'.repeat(40)

type Call = { path: string; method: string; body: unknown }

function serve(headSha: string, mergeStatus: number, merged = true): Call[] {
  const calls: Call[] = []
  setMainHttpClient({
    proxySession: () => null,
    fetch: async (input, init) => {
      const url = new URL(String(input))
      const method = init?.method ?? 'GET'
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : null
      calls.push({ path: url.pathname, method, body })
      if (url.pathname.endsWith('/merge')) {
        return mergeStatus === 200
          ? new Response(null, { status: 200 })
          : new Response(JSON.stringify({ message: 'Please try again later' }), {
              status: mergeStatus,
              headers: { 'content-type': 'application/json' }
            })
      }
      return new Response(
        JSON.stringify({
          number: 7,
          title: 'Work',
          html_url: 'https://gitea.example/team/repo/pulls/7',
          merged,
          head: { sha: headSha }
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    }
  })
  return calls
}

describe('mergeGiteaPullRequest', () => {
  afterEach(() => {
    setMainHttpClient(null)
    vi.clearAllMocks()
  })

  it('refuses to merge a PR that moved past the head the phone reviewed', async () => {
    const calls = serve(NEW_HEAD, 200)
    const result = await mergeGiteaPullRequest({
      repoPath: '/repo',
      number: 7,
      expectedHeadSha: OLD_HEAD
    })
    expect(result).toMatchObject({ ok: false, code: 'head_moved' })
    expect(calls.some((call) => call.method === 'POST')).toBe(false)
  })

  it('sends the method and the fence, then reports the merged PR', async () => {
    const calls = serve(OLD_HEAD, 200)
    const result = await mergeGiteaPullRequest({
      repoPath: '/repo',
      number: 7,
      method: 'squash',
      expectedHeadSha: OLD_HEAD
    })
    expect(result).toEqual({
      ok: true,
      merged: true,
      url: 'https://gitea.example/team/repo/pulls/7'
    })
    const post = calls.find((call) => call.method === 'POST')!
    expect(post.body).toEqual({ Do: 'squash', head_commit_id: OLD_HEAD })
    expect(invalidateScan).toHaveBeenCalledTimes(1)
  })

  it('turns a pre-check HTTP failure into a structured refusal instead of throwing', async () => {
    setMainHttpClient({
      proxySession: () => null,
      fetch: async () => new Response('denied', { status: 403 })
    })
    const result = await mergeGiteaPullRequest({
      repoPath: '/repo',
      number: 7,
      expectedHeadSha: OLD_HEAD
    })
    expect(result).toMatchObject({ ok: false, code: 'forbidden' })
    expect(invalidateScan).not.toHaveBeenCalled()
  })

  it('carries the server reason for a refused merge', async () => {
    serve(OLD_HEAD, 405)
    const result = await mergeGiteaPullRequest({
      repoPath: '/repo',
      number: 7,
      method: 'rebase-merge'
    })
    expect(result).toMatchObject({ ok: false, code: 'not_mergeable' })
    expect(result).toMatchObject({ error: expect.stringContaining('Please try again later') })
  })

  it('maps every refusal status', () => {
    expect(giteaMergeRefusal(403, null)).toMatchObject({ code: 'forbidden' })
    expect(giteaMergeRefusal(404, null)).toMatchObject({ code: 'not_found' })
    expect(giteaMergeRefusal(409, null)).toMatchObject({ code: 'not_mergeable' })
    expect(giteaMergeRefusal(422, null)).toMatchObject({ code: 'rejected' })
    expect(giteaMergeRefusal(500, null)).toMatchObject({ code: 'unknown' })
    expect(giteaMergeRefusal(null, null)).toMatchObject({ code: 'unknown' })
  })

  it('reports merged as unknown when the post-merge confirmation GET fails', async () => {
    setMainHttpClient({
      proxySession: () => null,
      fetch: async (input, init) => {
        const url = new URL(String(input))
        if (init?.method === 'POST' && url.pathname.endsWith('/merge')) {
          return new Response(null, { status: 200 })
        }
        return new Response('unavailable', { status: 503 })
      }
    })
    const result = await mergeGiteaPullRequest({
      repoPath: '/repo',
      number: 7,
      method: 'merge'
    })
    expect(result).toEqual({ ok: true, merged: null, url: null })
    expect(invalidateScan).toHaveBeenCalledTimes(1)
  })
})
