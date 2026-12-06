import { afterEach, describe, expect, it, vi } from 'vitest'
import { giteaApiBelongsToRepoHost, validateGiteaApiUrl } from './gitea-api-url'
import { giteaGetJsonAtBase, resolveGiteaAuth } from './gitea-request'
import { parseGiteaRepoRef } from '../repository-ref'

const { serverForRepo } = vi.hoisted(() => ({ serverForRepo: vi.fn() }))
vi.mock('../servers/gitea-server-store', () => ({
  getServerForRepo: serverForRepo
}))

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('Gitea credential destinations', () => {
  it.each([
    'ftp://localhost',
    'https://user:pass@git.example.com',
    'https://git.example.com?token=value',
    'https://git.example.com#fragment'
  ])('rejects %s', (url) => {
    expect(() => validateGiteaApiUrl(url)).toThrow()
  })

  it.each([
    'https://git.example.com:8443/gitea',
    'http://gitea:3000',
    'http://localhost:3000',
    'http://127.0.0.1:3000',
    'http://[::1]:3000'
  ])('accepts %s', (url) => {
    expect(validateGiteaApiUrl(url)).toBe(url)
  })

  it('never sends a saved token to a different host', async () => {
    vi.stubEnv('ORCA_GITEA_TOKEN', '')
    vi.stubEnv('ORCA_GITEA_API_BASE_URL', '')
    serverForRepo.mockImplementation(({ host }: { host: string }) =>
      host === 'git.example.com'
        ? { server: { apiBaseUrl: 'https://git.example.com/api/v1' }, token: 'saved-token' }
        : null
    )
    const repo = parseGiteaRepoRef('https://git.example.com.evil.test/team/project.git')
    if (!repo) {
      throw new Error('Missing test repository')
    }
    await expect(resolveGiteaAuth(repo)).resolves.toMatchObject({ token: null })
  })

  it('keeps an environment token on ORCA_GITEA_API_BASE_URL for a remote on another host', async () => {
    vi.stubEnv('ORCA_GITEA_TOKEN', 'env-token')
    vi.stubEnv('ORCA_GITEA_API_BASE_URL', 'https://git.example.com')
    serverForRepo.mockResolvedValue(null)
    const repo = parseGiteaRepoRef('https://other.example.com/team/project.git')
    if (!repo) {
      throw new Error('Missing test repository')
    }
    await expect(resolveGiteaAuth(repo)).resolves.toEqual({
      apiBaseUrl: 'https://git.example.com/api/v1',
      token: 'env-token'
    })
  })

  it('prefers a saved server for its remote over an environment token for another host', async () => {
    vi.stubEnv('ORCA_GITEA_TOKEN', 'env-token')
    vi.stubEnv('ORCA_GITEA_API_BASE_URL', 'https://git.example.com')
    const apiBaseUrl = 'https://other.example.com/api/v1'
    serverForRepo.mockResolvedValue({ server: { apiBaseUrl }, token: 'saved-token' })
    const repo = parseGiteaRepoRef('https://other.example.com/team/project.git')
    if (!repo) {
      throw new Error('Missing test repository')
    }
    await expect(resolveGiteaAuth(repo)).resolves.toEqual({ apiBaseUrl, token: 'saved-token' })
  })

  it('sends no environment token without a configured server URL', async () => {
    vi.stubEnv('ORCA_GITEA_TOKEN', 'env-token')
    vi.stubEnv('ORCA_GITEA_API_BASE_URL', '')
    serverForRepo.mockResolvedValue(null)
    const repo = parseGiteaRepoRef('https://git.example.com/team/project.git')
    if (!repo) {
      throw new Error('Missing test repository')
    }
    await expect(resolveGiteaAuth(repo)).resolves.toEqual({
      apiBaseUrl: 'https://git.example.com/api/v1',
      token: null
    })
  })

  it('sends the environment token to its API on another port for an SSH remote of that host', async () => {
    vi.stubEnv('ORCA_GITEA_TOKEN', 'env-token')
    vi.stubEnv('ORCA_GITEA_API_BASE_URL', 'http://git.lan:3000')
    serverForRepo.mockResolvedValue(null)
    const sameHost = parseGiteaRepoRef('git@git.lan:team/project.git')
    const otherHost = parseGiteaRepoRef('git@git.other:team/project.git')
    if (!sameHost || !otherHost) {
      throw new Error('Missing test repository')
    }
    await expect(resolveGiteaAuth(sameHost)).resolves.toEqual({
      apiBaseUrl: 'http://git.lan:3000/api/v1',
      token: 'env-token'
    })
    // The token still goes only to its configured server, never to the other host.
    await expect(resolveGiteaAuth(otherHost)).resolves.toEqual({
      apiBaseUrl: 'http://git.lan:3000/api/v1',
      token: 'env-token'
    })
  })

  it.each([
    ['[::1]', 'http://[::1]:3000/api/v1', true],
    ['[::1]:3000', 'http://[::1]:3000/api/v1', true],
    ['[::1]:3001', 'http://[::1]:3000/api/v1', false],
    ['[::2]', 'http://[::1]:3000/api/v1', false],
    ['git.lan:3001', 'http://git.lan:3000/api/v1', false]
  ])('matches repo host %s against %s: %s', (repoHost, apiBaseUrl, expected) => {
    expect(giteaApiBelongsToRepoHost(apiBaseUrl, repoHost)).toBe(expected)
  })

  it('sends the environment token to its API for a port-less IPv6 SSH remote', async () => {
    vi.stubEnv('ORCA_GITEA_TOKEN', 'env-token')
    vi.stubEnv('ORCA_GITEA_API_BASE_URL', 'http://[::1]:3000')
    serverForRepo.mockResolvedValue(null)
    const repo = parseGiteaRepoRef('ssh://git@[::1]/team/project.git')
    if (!repo) {
      throw new Error('Missing test repository')
    }
    await expect(resolveGiteaAuth(repo)).resolves.toEqual({
      apiBaseUrl: 'http://[::1]:3000/api/v1',
      token: 'env-token'
    })
  })

  it('matches a saved token to a non-default HTTPS port', async () => {
    vi.stubEnv('ORCA_GITEA_TOKEN', '')
    vi.stubEnv('ORCA_GITEA_API_BASE_URL', '')
    const apiBaseUrl = 'https://git.example.com:8443/api/v1'
    serverForRepo.mockImplementation((repo: { apiBaseUrl: string }) =>
      repo.apiBaseUrl === apiBaseUrl ? { server: { apiBaseUrl }, token: 'saved-token' } : null
    )
    const repo = parseGiteaRepoRef('https://git.example.com:8443/team/project.git')
    if (!repo) {
      throw new Error('Missing test repository')
    }
    await expect(resolveGiteaAuth(repo)).resolves.toEqual({ apiBaseUrl, token: 'saved-token' })
  })

  it('refuses redirects when sending a token', async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ login: 'tester' }))
    vi.stubGlobal('fetch', fetchMock)
    await giteaGetJsonAtBase('https://git.example.com/api/v1', '/user', { token: 'test-token' })
    expect(fetchMock).toHaveBeenCalledWith(
      expect.any(URL),
      expect.objectContaining({ redirect: 'error' })
    )
  })

  it('surfaces permission failures for task reads while preserving optional lookups', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async () => new Response('', { status: 403 }))
    )
    await expect(
      giteaGetJsonAtBase('https://git.example.com/api/v1', '/user', {}, true)
    ).rejects.toThrow('HTTP 403')
    await expect(giteaGetJsonAtBase('https://git.example.com/api/v1', '/user')).resolves.toBeNull()
  })
})
