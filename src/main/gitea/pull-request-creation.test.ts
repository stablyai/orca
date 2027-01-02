import { afterEach, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../network/http-client'

vi.mock('./repository-ref', () => ({
  getGiteaRepoRef: vi.fn(async () => ({
    owner: 'team',
    repo: 'repo',
    host: 'gitea.example',
    apiBaseUrl: 'https://gitea.example/api/v1'
  }))
}))

vi.mock('./servers/gitea-server-store', () => ({
  getServerForRepo: async () => null,
  getServerTokens: async () => []
}))

import {
  getGiteaAuthConfig,
  giteaApiBaseUrlForRepo,
  giteaTokenForBaseUrl,
  setGiteaApiBaseUrlResolver
} from './auth-config'
import { createGiteaPullRequest, isGiteaReviewCreationAuthenticated } from './pull-request-creation'
import type { GiteaRepoRef } from './repository-ref'
import { resolveGiteaAuth } from './requests/gitea-request'

afterEach(() => {
  setGiteaApiBaseUrlResolver(null)
  setMainHttpClient(null)
  vi.unstubAllEnvs()
})

const input = { provider: 'gitea', base: 'main', head: 'feature', title: 'A change' } as const

it('never attaches a token with a line break, which a logged fetch error would quote', async () => {
  vi.stubEnv('ORCA_GITEA_TOKEN', 'secret-token\nsecond-line')
  vi.stubEnv('ORCA_GITEA_API_BASE_URL', 'https://gitea.example')
  expect(
    giteaTokenForBaseUrl('https://gitea.example/api/v1', await getGiteaAuthConfig())
  ).toBeNull()
})

it('only reroutes a repo through the Settings server URL when it is on that host', async () => {
  const repo = { apiBaseUrl: 'https://gitea.example/api/v1' }
  // With a token set, the read does not start this machine's login shell, which would outlive the file.
  vi.stubEnv('ORCA_GITEA_TOKEN', 'fixture-token')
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

// An SSH remote, so the Settings URL may reroute it within the same host.
function repoAt(host: string): GiteaRepoRef {
  return {
    owner: 'team',
    repo: 'repo',
    host,
    apiBaseUrl: `https://${host}/api/v1`,
    webBaseUrl: `https://${host}`,
    explicitHttpRemote: false
  }
}

it('only sends ORCA_GITEA_TOKEN to the configured Gitea server URL', async () => {
  vi.stubEnv('ORCA_GITEA_TOKEN', 'secret-token')
  vi.stubEnv('ORCA_GITEA_API_BASE_URL', '')
  expect((await resolveGiteaAuth(repoAt('gitea.example'))).token).toBeNull()
  expect(await isGiteaReviewCreationAuthenticated('/repo')).toBe(false)

  setGiteaApiBaseUrlResolver(() => 'https://gitea.example')
  expect(await resolveGiteaAuth(repoAt('attacker.example'))).toEqual({
    apiBaseUrl: 'https://attacker.example/api/v1',
    token: null
  })
  expect(await resolveGiteaAuth(repoAt('gitea.example'))).toEqual({
    apiBaseUrl: 'https://gitea.example/api/v1',
    token: 'secret-token'
  })
  expect(await isGiteaReviewCreationAuthenticated('/repo')).toBe(true)

  // Non-http(s) URLs are rejected.
  setGiteaApiBaseUrlResolver(() => 'file:///etc/passwd')
  expect(await isGiteaReviewCreationAuthenticated('/repo')).toBe(false)

  // The env URL overrides the Settings URL and reaches every repo, so the token goes only there.
  setGiteaApiBaseUrlResolver(() => 'https://gitea.example')
  vi.stubEnv('ORCA_GITEA_API_BASE_URL', 'https://env.gitea.example')
  expect(await resolveGiteaAuth(repoAt('gitea.example'))).toEqual({
    apiBaseUrl: 'https://env.gitea.example/api/v1',
    token: 'secret-token'
  })
})
