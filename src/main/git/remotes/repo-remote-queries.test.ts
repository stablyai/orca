import { beforeEach, describe, expect, it, vi } from 'vitest'

const { readRemoteUrlMock, resolveEnterpriseGitHubRemoteMock } = vi.hoisted(() => ({
  readRemoteUrlMock: vi.fn(),
  resolveEnterpriseGitHubRemoteMock: vi.fn()
}))

vi.mock('./remote-url-read-cache', () => ({
  readRemoteUrl: readRemoteUrlMock
}))

vi.mock('./enterprise-github-remote', () => ({
  resolveEnterpriseGitHubRemote: resolveEnterpriseGitHubRemoteMock
}))

import { getRemoteCommitUrl } from './repo-remote-queries'

describe('getRemoteCommitUrl', () => {
  beforeEach(() => {
    readRemoteUrlMock.mockReset()
    resolveEnterpriseGitHubRemoteMock.mockReset()
  })

  it('forwards LocalGitExecOptions to remote URL and Enterprise GitHub resolution', async () => {
    readRemoteUrlMock.mockResolvedValue('https://github.example.com/Org/Repo.git\n')
    resolveEnterpriseGitHubRemoteMock.mockResolvedValue({
      host: 'github.example.com',
      path: 'Org/Repo',
      provider: 'github'
    })

    await expect(
      getRemoteCommitUrl('/home/user/repo', 'abc123', { wslDistro: 'Ubuntu' })
    ).resolves.toBe('https://github.example.com/Org/Repo/commit/abc123')

    expect(readRemoteUrlMock).toHaveBeenCalledWith(
      { repoPath: '/home/user/repo', wslDistro: 'Ubuntu' },
      'origin'
    )
    expect(resolveEnterpriseGitHubRemoteMock).toHaveBeenCalledWith(
      '/home/user/repo',
      'https://github.example.com/Org/Repo.git',
      { wslDistro: 'Ubuntu' }
    )
  })
})
