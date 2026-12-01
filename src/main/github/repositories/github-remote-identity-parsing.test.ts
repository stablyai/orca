import { describe, expect, it } from 'vitest'
import {
  gitHubSshConfigHostAlias,
  parseGitHubOwnerRepo,
  parseGitHubOwnerRepoWithResolvedSshHostname,
  parseGitHubRemoteIdentity,
  rawSshTransportHost,
  remoteUrlUsesSshTransport
} from './github-remote-identity-parsing'

describe('parseGitHubOwnerRepo', () => {
  it('reads a Teleport git remote as the GitHub repository it names', () => {
    expect(parseGitHubOwnerRepo('teleport://github.com/gravitational/teleport.git')).toEqual({
      owner: 'gravitational',
      repo: 'teleport'
    })
  })
})

describe('scp-style remotes without a user', () => {
  it('are SSH remotes, while URLs and local paths are not read as host:path', () => {
    const ownerRepo = { owner: 'owner', repo: 'repo' }
    expect(parseGitHubOwnerRepo('github.com:owner/repo.git')).toEqual(ownerRepo)
    expect(gitHubSshConfigHostAlias('gh:owner/repo.git')).toBe('gh')
    expect(parseGitHubOwnerRepoWithResolvedSshHostname('gh:owner/repo.git', 'github.com')).toEqual(
      ownerRepo
    )

    expect(rawSshTransportHost('ssh://git@github.com:22/owner/repo')).toBe('github.com')
    expect(rawSshTransportHost('git+ssh://git@github.com/owner/repo')).toBe('github.com')
    const localPaths = [
      'C:\\src\\repo',
      'C:/src/repo',
      'C:repo',
      '/home/me/repo',
      '../repo',
      './a:b',
      './a:b/c'
    ]
    const notSsh = [
      'https://ghe.example.com/owner/repo.git',
      'teleport://ghe.example.com/owner/repo.git',
      'file:///srv/git/owner/repo.git',
      ...localPaths
    ]
    expect(notSsh.filter(remoteUrlUsesSshTransport)).toEqual([])
    expect(notSsh.filter((remote) => rawSshTransportHost(remote) !== null)).toEqual([])
    expect(localPaths.filter((path) => parseGitHubRemoteIdentity(path) !== null)).toEqual([])
  })
})
