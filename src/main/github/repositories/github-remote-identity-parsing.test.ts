import { describe, expect, it } from 'vitest'
import { parseHostedRemote } from '../../git/remotes/hosted-remote-url'
import { sshUrlPort } from '../../git/remotes/ssh-alias-remote'
import {
  gitHubSshConfigHostAlias,
  parseGitHubOwnerRepo,
  parseGitHubOwnerRepoWithResolvedSshHostname,
  parseGitHubRemoteIdentity,
  rawSshTransportHost,
  remoteUrlUsesSshTransport
} from './github-remote-identity-parsing'

describe('parseGitHubOwnerRepo', () => {
  it('recognizes ssh+git URLs as GitHub SSH remotes', () => {
    const remote = 'ssh+git://git@github.com/acme/widget.git'
    expect(parseGitHubOwnerRepo(remote)).toEqual({ owner: 'acme', repo: 'widget' })
    expect(remoteUrlUsesSshTransport(remote)).toBe(true)
    expect(rawSshTransportHost(remote)).toBe('github.com')
    expect(parseHostedRemote(remote)).toEqual({
      provider: 'github',
      host: 'github.com',
      path: 'acme/widget'
    })
  })

  it('preserves the SSH host alias for ssh+git URLs with a port', () => {
    const remote = 'ssh+git://git@GitHub-Work:2222/acme/widget.git'
    expect(gitHubSshConfigHostAlias(remote)).toBe('GitHub-Work')
    expect(sshUrlPort(remote)).toBe(2222)
    expect(parseGitHubOwnerRepoWithResolvedSshHostname(remote, 'github.com')).toEqual({
      owner: 'acme',
      repo: 'widget'
    })
  })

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

  it('reads www.github.com as github.com without folding any other www or look-alike host', () => {
    for (const remote of [
      'https://www.github.com/o/r.git',
      'http://www.github.com/o/r.git',
      'git@www.github.com:o/r.git',
      'ssh://git@www.github.com/o/r.git'
    ]) {
      expect(parseGitHubRemoteIdentity(remote)).toEqual({
        host: 'github.com',
        owner: 'o',
        repo: 'r'
      })
    }
    for (const host of [
      'www.github.acme.internal',
      'www.github.com:8443',
      'evilgithub.com',
      'www.github.com.evil.com'
    ]) {
      expect(parseGitHubRemoteIdentity(`https://${host}/o/r.git`)?.host).toBe(host)
    }
  })

  it('rejects SCP-style remotes with nested paths or empty repo names', () => {
    expect(parseGitHubRemoteIdentity('git@github.com:group/sub/repo.git')).toBeNull()
    expect(parseGitHubRemoteIdentity('git@github.com:stablyai/.git')).toBeNull()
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
