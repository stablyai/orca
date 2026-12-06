import { afterEach, expect, it, vi } from 'vitest'
import { getGiteaPullRequestForBranch } from './client'
import { _resetGiteaPullRequestScanCache } from './pull-request-scan-cache'

vi.mock('./repository-ref', () => ({
  getGiteaRepoRef: async (repoPath: string) => {
    const host = repoPath === '/one' ? 'one.example' : 'two.example'
    return {
      host,
      owner: 'team',
      repo: 'repo',
      apiBaseUrl: `https://${host}/api/v1`,
      webBaseUrl: `https://${host}`,
      explicitHttpRemote: false
    }
  }
}))

vi.mock('./servers/gitea-server-store', () => ({
  getServerForRepo: async () => null,
  getServerTokens: async () => []
}))

afterEach(() => {
  _resetGiteaPullRequestScanCache()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('scans same-named repos on two hosts separately when one server URL is configured', async () => {
  vi.stubEnv('ORCA_GITEA_API_BASE_URL', 'https://gitea.example')
  vi.stubEnv('ORCA_GITEA_TOKEN', '')
  const scans: string[] = []
  vi.stubGlobal('fetch', async (input: URL) => {
    scans.push(input.pathname)
    return Response.json([])
  })

  await getGiteaPullRequestForBranch('/one', 'feature')
  await getGiteaPullRequestForBranch('/two', 'feature')

  expect(scans).toEqual(['/api/v1/repos/team/repo/pulls', '/api/v1/repos/team/repo/pulls'])
})
