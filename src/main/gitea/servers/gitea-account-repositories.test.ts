import { afterEach, expect, it, vi } from 'vitest'

const { getJson, serverTokens } = vi.hoisted(() => ({
  getJson: vi.fn(),
  serverTokens: vi.fn()
}))

vi.mock('../requests/gitea-request', () => ({ giteaGetJsonAtBase: getJson }))
vi.mock('../auth-config', () => ({
  getGiteaAuthConfig: () => ({ apiBaseUrl: null, token: null })
}))
vi.mock('./gitea-server-store', () => ({
  getServerTokens: serverTokens,
  giteaApiBaseKey: (value: string) => value
}))

import { listGiteaAccountRepositories } from './gitea-account-repositories'

afterEach(() => {
  vi.clearAllMocks()
})

function server(apiBaseUrl: string) {
  return { server: { apiBaseUrl }, token: 'token' }
}

function repository(name: string, host: string) {
  return { full_name: name, clone_url: `https://${host}/${name}.git` }
}

it('drops a server whose later page failed instead of listing its first page as complete', async () => {
  serverTokens.mockResolvedValue([
    server('https://one.example/api/v1'),
    server('https://two.example/api/v1')
  ])
  getJson.mockImplementation(
    async (base: string, _path: string, options: { searchParams: { page: number } }) => {
      const page = options.searchParams.page
      if (base.includes('one.example')) {
        if (page === 2) {
          throw new Error('Gitea request failed: HTTP 500')
        }
        return [repository('team/one', 'one.example')]
      }
      return page === 1 ? [repository('team/two', 'two.example')] : []
    }
  )

  await expect(listGiteaAccountRepositories()).resolves.toEqual([
    expect.objectContaining({ fullName: 'team/two' })
  ])
  expect(getJson).toHaveBeenCalledWith(expect.any(String), '/user/repos', expect.any(Object), true)
})

it('reports the failure when no connected server could be listed', async () => {
  serverTokens.mockResolvedValue([server('https://one.example/api/v1')])
  getJson.mockRejectedValue(new Error('Gitea request failed: HTTP 401'))
  await expect(listGiteaAccountRepositories()).rejects.toThrow('HTTP 401')
})
