import { describe, expect, it } from 'vitest'
import {
  gitHubSshConfigHostAlias,
  parseGitHubOwnerRepo,
  parseGitHubOwnerRepoWithResolvedSshHostname,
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
  it('reads github.com:owner/repo as GitHub over SSH and leaves every other user-less remote alone', () => {
    const ownerRepo = { owner: 'owner', repo: 'repo' }
    expect(parseGitHubOwnerRepo('github.com:owner/repo.git')).toEqual(ownerRepo)
    expect(parseGitHubOwnerRepo('ssh.github.com:owner/repo')).toEqual(ownerRepo)
    expect(remoteUrlUsesSshTransport('github.com:owner/repo.git')).toBe(true)
    expect(rawSshTransportHost('GitHub.com:owner/repo.git')).toBe('GitHub.com')
    expect(gitHubSshConfigHostAlias('github.com:owner/repo.git')).toBe(null)

    // Remote helpers, other forges, ssh aliases and local paths keep what they had before.
    const untouched = [
      'gcrypt::git@github.com:owner/repo.git',
      'github.com::owner/repo.git',
      'gitlab.com:group/project.git',
      'ghe.example.com:owner/repo.git',
      'gh:owner/repo.git',
      'https://github.com/owner/repo.git',
      'C:\\src\\repo',
      'C:/src/repo',
      'C:repo',
      '/home/me/repo',
      './github.com:owner/repo'
    ]
    expect(untouched.filter(remoteUrlUsesSshTransport)).toEqual([])
    expect(untouched.filter((remote) => rawSshTransportHost(remote) !== null)).toEqual([])
    expect(untouched.filter((remote) => gitHubSshConfigHostAlias(remote) !== null)).toEqual([])
    expect(
      untouched.filter(
        (remote) => parseGitHubOwnerRepoWithResolvedSshHostname(remote, 'github.com') !== null
      )
    ).toEqual(['https://github.com/owner/repo.git'])
  })
})
