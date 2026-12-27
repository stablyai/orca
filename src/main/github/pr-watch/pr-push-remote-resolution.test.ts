import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PRWatchWorkspace } from './pr-watch-types'

const mocks = vi.hoisted(() => ({
  classifyGitHubOwnerRepoFromRemoteUrl: vi.fn(),
  getEnterpriseGitHubRepoSlugForRemoteUrl: vi.fn()
}))

vi.mock('../repositories/github-ssh-host-alias-resolution', () => ({
  classifyGitHubOwnerRepoFromRemoteUrl: mocks.classifyGitHubOwnerRepoFromRemoteUrl
}))

vi.mock('../repositories/github-enterprise-repository', () => ({
  getEnterpriseGitHubRepoSlugForRemoteUrl: mocks.getEnterpriseGitHubRepoSlugForRemoteUrl
}))

import { resolvePushRemote } from './pr-push-remote-resolution'

const workspace: PRWatchWorkspace = {
  repoId: 'repo-1',
  repoPath: '/repo',
  checkoutPath: '/repo',
  repoKind: 'git',
  branch: 'feat',
  connectionId: null
}

afterEach(() => {
  vi.clearAllMocks()
})

describe('resolvePushRemote', () => {
  it('preserves exact HTTP(S) host authority including ports without remapping via enterprise inventory', async () => {
    mocks.classifyGitHubOwnerRepoFromRemoteUrl.mockResolvedValue({ kind: 'not-github' })

    const withPort = await resolvePushRemote(workspace, {
      remoteUrl: 'https://git.example:8443/team/app.git',
      remote: { host: 'git.example', owner: 'team', repo: 'app' },
      newSha: 'a'.repeat(40)
    })
    const otherPort = await resolvePushRemote(workspace, {
      remoteUrl: 'https://git.example:9443/team/app.git',
      remote: { host: 'git.example', owner: 'team', repo: 'app' },
      newSha: 'a'.repeat(40)
    })
    const noPort = await resolvePushRemote(workspace, {
      remoteUrl: 'https://git.example/team/app.git',
      remote: { host: 'git.example', owner: 'team', repo: 'app' },
      newSha: 'a'.repeat(40)
    })

    expect(withPort).toEqual({ host: 'git.example:8443', owner: 'team', repo: 'app' })
    expect(otherPort).toEqual({ host: 'git.example:9443', owner: 'team', repo: 'app' })
    expect(noPort).toEqual({ host: 'git.example', owner: 'team', repo: 'app' })
    expect(mocks.getEnterpriseGitHubRepoSlugForRemoteUrl).not.toHaveBeenCalled()
  })

  it('resolves GHES SSH host aliases through enterprise remote lookup', async () => {
    mocks.classifyGitHubOwnerRepoFromRemoteUrl.mockResolvedValue({ kind: 'not-github' })
    mocks.getEnterpriseGitHubRepoSlugForRemoteUrl
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ host: 'ghe.corp.example', owner: 'team', repo: 'app' })

    const remote = await resolvePushRemote(workspace, {
      remoteUrl: 'ghe-work:team/app.git',
      remote: { host: 'ghe-work', owner: 'team', repo: 'app' },
      newSha: 'a'.repeat(40)
    })

    expect(remote).toEqual({ host: 'ghe.corp.example', owner: 'team', repo: 'app' })
  })

  it('returns null (retryable) when enterprise SSH remote probe is indeterminate', async () => {
    mocks.classifyGitHubOwnerRepoFromRemoteUrl.mockResolvedValue({ kind: 'not-github' })
    mocks.getEnterpriseGitHubRepoSlugForRemoteUrl.mockResolvedValue(undefined)

    const remote = await resolvePushRemote(workspace, {
      remoteUrl: 'git@ghe-work:team/app.git',
      remote: { host: 'ghe-work', owner: 'team', repo: 'app' },
      newSha: 'a'.repeat(40)
    })

    expect(remote).toBeNull()
  })
})
