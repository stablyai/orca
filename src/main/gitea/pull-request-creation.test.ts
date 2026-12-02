import { afterEach, expect, it, vi } from 'vitest'

vi.mock('./repository-ref', () => ({
  getGiteaRepoRef: async () => ({
    owner: 'team',
    repo: 'repo',
    apiBaseUrl: 'https://gitea.example/api/v1'
  })
}))

import { setGiteaApiBaseUrlResolver } from './auth-config'
import { giteaAuthHeadersForBaseUrl } from './client'
import { createGiteaPullRequest, isGiteaReviewCreationAuthenticated } from './pull-request-creation'

afterEach(() => {
  setGiteaApiBaseUrlResolver(null)
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

const input = { provider: 'gitea', base: 'main', head: 'feature', title: 'A change' } as const

function stubFetch(createResponse: () => Response): void {
  vi.stubEnv('ORCA_GITEA_TOKEN', 'test-token')
  vi.stubEnv('ORCA_GITEA_API_BASE_URL', 'https://gitea.example')
  vi.stubGlobal('fetch', async (_input: string | URL, init?: RequestInit) =>
    init?.method === 'POST'
      ? createResponse()
      : Response.json([
          {
            number: 17,
            title: 'A change',
            state: 'open',
            html_url: 'https://gitea.example/team/repo/pulls/17',
            head: { ref: 'feature' }
          }
        ])
  )
}

it('reports the existing review when a successful create response is unreadable', async () => {
  stubFetch(
    () =>
      new Response('{"number":', {
        status: 201,
        headers: { 'content-type': 'application/json;charset=utf-8' }
      })
  )

  expect(await createGiteaPullRequest('/repo', input, 'local')).toMatchObject({
    ok: false,
    code: 'already_exists',
    existingReview: { number: 17, url: 'https://gitea.example/team/repo/pulls/17' }
  })
})

it('does not suggest creation completed when a success response is a non-JSON page', async () => {
  stubFetch(
    () =>
      new Response('<html>Sign in</html>', {
        status: 203,
        headers: { 'content-type': 'text/html' }
      })
  )

  expect(await createGiteaPullRequest('/repo', input, 'local')).toMatchObject({
    ok: false,
    code: 'unknown'
  })
})

it('only attaches ORCA_GITEA_TOKEN when ORCA_GITEA_API_BASE_URL matches the request origin', () => {
  vi.stubEnv('ORCA_GITEA_TOKEN', 'secret-token')
  vi.stubEnv('ORCA_GITEA_API_BASE_URL', '')
  expect(giteaAuthHeadersForBaseUrl('https://attacker.example/api/v1')).toEqual({})
  expect(isGiteaReviewCreationAuthenticated()).toBe(false)

  vi.stubEnv('ORCA_GITEA_API_BASE_URL', 'https://gitea.example')
  expect(giteaAuthHeadersForBaseUrl('https://attacker.example/api/v1')).toEqual({})
  expect(giteaAuthHeadersForBaseUrl('https://gitea.example/api/v1')).toEqual({
    Authorization: 'token secret-token'
  })
  expect(isGiteaReviewCreationAuthenticated()).toBe(true)
})

it('uses persisted giteaApiBaseUrl setting when ORCA_GITEA_API_BASE_URL is unset and lets env override it', () => {
  vi.stubEnv('ORCA_GITEA_TOKEN', 'secret-token')
  vi.stubEnv('ORCA_GITEA_API_BASE_URL', '')
  setGiteaApiBaseUrlResolver(() => 'https://gitea.example')

  expect(giteaAuthHeadersForBaseUrl('https://gitea.example/api/v1')).toEqual({
    Authorization: 'token secret-token'
  })
  expect(giteaAuthHeadersForBaseUrl('https://attacker.example/api/v1')).toEqual({})
  expect(isGiteaReviewCreationAuthenticated()).toBe(true)

  // Non-http(s) URLs are rejected.
  setGiteaApiBaseUrlResolver(() => 'file:///etc/passwd')
  expect(giteaAuthHeadersForBaseUrl('file:///etc/passwd')).toEqual({})
  expect(isGiteaReviewCreationAuthenticated()).toBe(false)

  // Explicit env var takes precedence over settings.
  vi.stubEnv('ORCA_GITEA_API_BASE_URL', 'https://env.gitea.example')
  expect(giteaAuthHeadersForBaseUrl('https://env.gitea.example/api/v1')).toEqual({
    Authorization: 'token secret-token'
  })
  expect(giteaAuthHeadersForBaseUrl('https://gitea.example/api/v1')).toEqual({})
})
