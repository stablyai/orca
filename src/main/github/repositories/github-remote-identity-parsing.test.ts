import { describe, expect, it } from 'vitest'
import {
  effectiveGitHubRemoteHost,
  gitHubSshConfigHostAlias,
  parseGitHubOwnerRepo,
  parseGitHubOwnerRepoWithResolvedSshHostname,
  parseGitHubRemoteIdentity,
  rawSshTransportHost,
  remoteUrlUsesSshTransport
} from './github-remote-identity-parsing'

describe('parseGitHubOwnerRepo', () => {
  it('parses SCP-style GitHub SSH remotes with leading or trailing slashes', () => {
    expect(parseGitHubOwnerRepo('git@github.com:/stablyai/orca.git')).toEqual({
      owner: 'stablyai',
      repo: 'orca'
    })
    expect(parseGitHubOwnerRepo('git@github.com:stablyai/orca/')).toEqual({
      owner: 'stablyai',
      repo: 'orca'
    })
    expect(parseGitHubOwnerRepo('git@github.com:/stablyai/orca.git/')).toEqual({
      owner: 'stablyai',
      repo: 'orca'
    })
  })

  it('preserves SSH host alias expansion for SCP-style remotes with a leading slash', () => {
    const remote = 'git@github-work:/stablyai/orca.git'
    expect(parseGitHubRemoteIdentity(remote)).toEqual({
      host: 'github-work',
      owner: 'stablyai',
      repo: 'orca'
    })
    expect(gitHubSshConfigHostAlias(remote)).toBe('github-work')
    expect(parseGitHubOwnerRepoWithResolvedSshHostname(remote, 'github.com')).toEqual({
      owner: 'stablyai',
      repo: 'orca'
    })
  })

  it('rejects SCP-style remotes with nested paths or empty repo names', () => {
    expect(parseGitHubRemoteIdentity('git@github.com:group/sub/repo.git')).toBeNull()
    expect(parseGitHubRemoteIdentity('git@github.com:stablyai/.git')).toBeNull()
  })

  it('normalizes web www.github.com remotes to github.com while preserving SSH alias expansion and rejecting other hosts', () => {
    const githubIdentity = { host: 'github.com', owner: 'org', repo: 'repo' }
    const ownerRepo = { owner: 'org', repo: 'repo' }
    for (const remote of [
      'https://www.github.com/org/repo.git',
      'http://www.github.com/org/repo.git'
    ]) {
      expect(parseGitHubRemoteIdentity(remote)).toEqual(githubIdentity)
      expect(parseGitHubOwnerRepo(remote)).toEqual(ownerRepo)
    }

    for (const remote of [
      'git@www.github.com:org/repo.git',
      'ssh://git@www.github.com/org/repo.git'
    ]) {
      expect(parseGitHubRemoteIdentity(remote)).toEqual({
        host: 'www.github.com',
        owner: 'org',
        repo: 'repo'
      })
      expect(gitHubSshConfigHostAlias(remote)).toBe('www.github.com')
      expect(parseGitHubOwnerRepoWithResolvedSshHostname(remote, 'www.github.com')).toEqual(
        ownerRepo
      )
      expect(parseGitHubOwnerRepoWithResolvedSshHostname(remote, 'github.com')).toEqual(ownerRepo)
      expect(parseGitHubOwnerRepoWithResolvedSshHostname(remote, 'github.acme.internal')).toBeNull()
    }
    expect(effectiveGitHubRemoteHost('www.github.com')).toBe('github.com')
    expect(effectiveGitHubRemoteHost('www.github.com', 'github.acme.internal')).toBe(
      'github.acme.internal'
    )

    for (const [remote, host] of [
      ['https://www.github.acme.internal/org/repo.git', 'www.github.acme.internal'],
      ['https://www.github.com:8443/org/repo.git', 'www.github.com:8443'],
      ['https://www.ssh.github.com/org/repo.git', 'www.ssh.github.com']
    ]) {
      expect(parseGitHubRemoteIdentity(remote)).toEqual({ host, owner: 'org', repo: 'repo' })
      expect(parseGitHubOwnerRepo(remote)).toBeNull()
    }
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
