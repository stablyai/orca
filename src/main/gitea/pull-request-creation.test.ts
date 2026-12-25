import { afterEach, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../network/http-client'

vi.mock('./repository-ref', () => ({
  getGiteaRepoRef: vi.fn(async () => ({
    owner: 'team',
    repo: 'repo',
    apiBaseUrl: 'https://gitea.example/api/v1'
  }))
}))

import {
  getGiteaAuthConfig,
  giteaApiBaseUrlForRepo,
  setGiteaApiBaseUrlResolver
} from './auth-config'
import { giteaAuthHeadersForBaseUrl } from './client'
import { createGiteaPullRequest, isGiteaReviewCreationAuthenticated } from './pull-request-creation'

afterEach(() => {
  setGiteaApiBaseUrlResolver(null)
  setMainHttpClient(null)
  vi.unstubAllEnvs()
})

const input = { provider: 'gitea', base: 'main', head: 'feature', title: 'A change' } as const

async function authHeadersFor(baseUrl: string): Promise<Record<string, string>> {
  return giteaAuthHeadersForBaseUrl(baseUrl, await getGiteaAuthConfig())
}

it('only attaches ORCA_GITEA_TOKEN when ORCA_GITEA_API_BASE_URL matches the request origin', async () => {
  vi.stubEnv('ORCA_GITEA_TOKEN', 'secret-token')
  vi.stubEnv('ORCA_GITEA_API_BASE_URL', '')
  expect(await authHeadersFor('https://attacker.example/api/v1')).toEqual({})
  expect(await isGiteaReviewCreationAuthenticated()).toBe(false)

  vi.stubEnv('ORCA_GITEA_API_BASE_URL', 'https://gitea.example')
  expect(await authHeadersFor('https://attacker.example/api/v1')).toEqual({})
  expect(await authHeadersFor('https://gitea.example/api/v1')).toEqual({
    Authorization: 'token secret-token'
  })
  expect(await isGiteaReviewCreationAuthenticated()).toBe(true)
})

it('never attaches a token with a line break, which a logged fetch error would quote', async () => {
  vi.stubEnv('ORCA_GITEA_TOKEN', 'secret-token\nsecond-line')
  vi.stubEnv('ORCA_GITEA_API_BASE_URL', 'https://gitea.example')
  expect(await authHeadersFor('https://gitea.example/api/v1')).toEqual({})
})

it('only reroutes a repo through the Settings server URL when it is on that host', async () => {
  const repo = { apiBaseUrl: 'https://gitea.example/api/v1' }
  vi.stubEnv('ORCA_GITEA_API_BASE_URL', '')

  setGiteaApiBaseUrlResolver(() => 'https://other.example')
  expect(await giteaApiBaseUrlForRepo(repo)).toBe('https://gitea.example/api/v1')

  // Same host may correct protocol, port, or subpath inferred from an SSH remote.
  setGiteaApiBaseUrlResolver(() => 'http://gitea.example:3000/sub')
  expect(await giteaApiBaseUrlForRepo(repo)).toBe('http://gitea.example:3000/sub/api/v1')

  // An explicit HTTP(S) remote already fixed those; never redirect it (STA-21868).
  expect(await giteaApiBaseUrlForRepo({ ...repo, explicitHttpRemote: true })).toBe(
    'https://gitea.example/api/v1'
  )

  // The env override keeps its documented process-wide reach for uninferable remotes.
  vi.stubEnv('ORCA_GITEA_API_BASE_URL', 'https://env.gitea.example')
  expect(await giteaApiBaseUrlForRepo(repo)).toBe('https://env.gitea.example/api/v1')
})

it('creates the PR on the repository host, not a Settings server on another host', async () => {
  vi.stubEnv('ORCA_GITEA_TOKEN', 'secret-token')
  vi.stubEnv('ORCA_GITEA_API_BASE_URL', '')
  setGiteaApiBaseUrlResolver(() => 'https://settings.example')
  const requested: string[] = []
  setMainHttpClient({
    fetch: async (input: string | URL, init?: RequestInit) => {
      requested.push(String(input))
      return init?.method === 'POST'
        ? Response.json(
            {
              number: 23,
              title: 'A change',
              state: 'open',
              html_url: 'https://gitea.example/team/repo/pulls/23',
              head: { ref: 'feature' }
            },
            { status: 201 }
          )
        : Response.json([])
    },
    proxySession: () => null
  })

  expect(await createGiteaPullRequest('/repo', input, 'local')).toMatchObject({
    ok: true,
    number: 23
  })
  expect(requested.length).toBeGreaterThan(0)
  for (const url of requested) {
    expect(new URL(url).origin).toBe('https://gitea.example')
  }
})

it.each([
  {
    status: 409,
    message:
      'pull request already exists for these targets [id: 7, issue_id: 7, head_repo_id: 1, base_repo_id: 1, head_branch: fix/authentication-loop, base_branch: main]',
    code: 'already_exists'
  },
  { status: 401, message: 'token is required', code: 'auth_required' }
])('reads a $status create failure as $code', async ({ status, message, code }) => {
  setMainHttpClient({
    fetch: async (_input: string | URL, init?: RequestInit) =>
      init?.method === 'POST'
        ? Response.json({ message, url: 'https://gitea.example/api/swagger' }, { status })
        : Response.json([]),
    proxySession: () => null
  })

  expect(
    await createGiteaPullRequest('/repo', { ...input, head: 'fix/authentication-loop' }, 'local')
  ).toMatchObject({ ok: false, code })
})
