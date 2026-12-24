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
import { getGiteaRepoRef } from './repository-ref'
import { getForgeProviderById } from '../source-control/forge-provider'

afterEach(() => {
  setGiteaApiBaseUrlResolver(null)
  setMainHttpClient(null)
  vi.unstubAllEnvs()
})

const input = { provider: 'gitea', base: 'main', head: 'feature', title: 'A change' } as const

function stubFetch(createResponse: (init?: RequestInit) => Response): void {
  vi.stubEnv('ORCA_GITEA_TOKEN', 'test-token')
  vi.stubEnv('ORCA_GITEA_API_BASE_URL', 'https://gitea.example')
  setMainHttpClient({
    fetch: async (_input: string | URL, init?: RequestInit) =>
      init?.method === 'POST'
        ? createResponse(init)
        : Response.json([
            {
              number: 17,
              title: 'A change',
              state: 'open',
              html_url: 'https://gitea.example/team/repo/pulls/17',
              head: { ref: 'feature' }
            }
          ]),
    proxySession: () => null
  })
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

it('uses persisted giteaApiBaseUrl setting when ORCA_GITEA_API_BASE_URL is unset and lets env override it', async () => {
  vi.stubEnv('ORCA_GITEA_TOKEN', 'secret-token')
  vi.stubEnv('ORCA_GITEA_API_BASE_URL', '')
  setGiteaApiBaseUrlResolver(() => 'https://gitea.example')

  expect(await authHeadersFor('https://gitea.example/api/v1')).toEqual({
    Authorization: 'token secret-token'
  })
  expect(await authHeadersFor('https://attacker.example/api/v1')).toEqual({})
  expect(await isGiteaReviewCreationAuthenticated()).toBe(true)

  // Non-http(s) URLs are rejected.
  setGiteaApiBaseUrlResolver(() => 'file:///etc/passwd')
  expect(await authHeadersFor('file:///etc/passwd')).toEqual({})
  expect(await isGiteaReviewCreationAuthenticated()).toBe(false)

  // Explicit env var takes precedence over settings.
  vi.stubEnv('ORCA_GITEA_API_BASE_URL', 'https://env.gitea.example')
  expect(await authHeadersFor('https://env.gitea.example/api/v1')).toEqual({
    Authorization: 'token secret-token'
  })
  expect(await authHeadersFor('https://gitea.example/api/v1')).toEqual({})
})

it('marks a draft with the WIP: title prefix, since Gitea has no draft field', async () => {
  const sent: unknown[] = []
  stubFetch((init) => {
    sent.push(JSON.parse(String(init?.body)))
    return Response.json({ number: 5, state: 'open' }, { status: 201 })
  })

  await createGiteaPullRequest('/repo', { ...input, draft: true }, 'local')
  await createGiteaPullRequest('/repo', { ...input, title: '[wip] A change', draft: true }, 'local')

  expect(sent).toEqual([
    { base: 'main', head: 'feature', title: 'WIP: A change', body: '' },
    { base: 'main', head: 'feature', title: '[wip] A change', body: '' }
  ])
})

it('resolves a WSL repository remote through the distro the create request names', async () => {
  stubFetch(() =>
    Response.json(
      {
        number: 31,
        title: 'A change',
        state: 'open',
        html_url: 'https://gitea.example/team/repo/pulls/31',
        head: { ref: 'feature' }
      },
      { status: 201 }
    )
  )
  const repo = {
    host: 'gitea.example',
    owner: 'team',
    repo: 'repo',
    apiBaseUrl: 'https://gitea.example/api/v1',
    webBaseUrl: 'https://gitea.example',
    explicitHttpRemote: false
  }
  // Why through the provider: it dropped the options before they reached Gitea.
  // Git on Windows cannot read a WSL Linux path, so the remote resolves only through the distro.
  vi.mocked(getGiteaRepoRef).mockImplementationOnce(async (_repoPath, _connectionId, gitOptions) =>
    gitOptions?.wslDistro === 'Ubuntu' ? repo : null
  )

  expect(
    await getForgeProviderById('gitea').createReview?.('/home/dev/repo', input, 'local', {
      localGitExecOptions: { wslDistro: 'Ubuntu' }
    })
  ).toMatchObject({ ok: true, number: 31 })
})
