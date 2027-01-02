import { describe, expect, it } from 'vitest'
import { isSameCloneRemote, normalizeGitRemoteUrl } from '#shared/git/remotes/git-remote-identity'
import { parseHostedRemote } from '../../git/remotes/hosted-remote-url'
import { sshUrlPort } from '../../git/remotes/ssh-alias-remote'
import {
  gitHubSshConfigHostAlias,
  parseGitHubOwnerRepo,
  parseGitHubOwnerRepoWithResolvedSshHostname,
  parseGitHubRemoteIdentity,
  parseGitHubRemoteCandidate,
  rawSshTransportHost,
  remoteUrlUsesSshTransport
} from './github-remote-identity-parsing'

describe('isSameCloneRemote', () => {
  const ssh = 'ssh://git@ssh.github.com:443/facebook/react.git'
  const https = 'https://github.com/facebook/react.git'
  const customPort = 'https://github.com:8443/facebook/react.git'
  const gitLabSsh = 'ssh://git@altssh.gitlab.com:443/org/app.git'

  it.each([
    [ssh, https, true],
    // Why: a pasted www.github.com link named the same repository but was treated as another checkout.
    ['https://www.github.com/facebook/react.git', https, true],
    ['https://www.github.com:8443/facebook/react.git', https, false],
    [`\u00a0${ssh}`, https, true],
    [gitLabSsh, 'https://gitlab.com/org/app.git', true],
    ['git@[ssh.github.com:443]:facebook/react.git', https, true],
    ['git+ssh://git@ssh.github.com:443/facebook/react.git', https, true],
    ['ssh+git://git@ssh.github.com:443/facebook/react.git', https, true],
    ['git://github.com/facebook/react.git', https, true],
    ['file://ssh.github.com/facebook/react.git', https, false],
    ['git://ssh.github.com/facebook/react.git', https, false],
    ['ssh://git@ssh.github.com:2222/facebook/react.git', https, false],
    ['git@[ssh.github.com:2222]:facebook/react.git', https, false],
    ['ssh://git@altssh.gitlab.com:2222/org/app.git', 'https://gitlab.com/org/app.git', false],
    [ssh, customPort, false],
    [https, customPort, false],
    [ssh, 'https://github.com/facebook/react-native.git', false],
    ['ssh://git@ssh.git.example:443/org/app.git', 'https://git.example/org/app.git', false],
    ['git@github.com:facebook/react.git', 'https://github.com/Facebook/React', true],
    [ssh, 'https://www.github.com/Facebook/React', true],
    [gitLabSsh, 'https://gitlab.com/Org/App', true],
    ['git@bitbucket.org:team/app.git', 'https://bitbucket.org/Team/App', true],
    ['git@git.example:team/app.git', 'https://git.example/Team/App', false],
    [customPort, 'https://github.com:8443/Facebook/React.git', false]
  ])('compares %s with %s in either direction', (left, right, matches) => {
    expect(isSameCloneRemote(left, right)).toBe(matches)
    expect(isSameCloneRemote(right, left)).toBe(matches)
  })

  it('preserves SSH host names in stored keys', () => {
    expect(normalizeGitRemoteUrl(ssh)).toBe('ssh.github.com/facebook/react')
    expect(normalizeGitRemoteUrl(gitLabSsh)).toBe('altssh.gitlab.com/org/app')
  })
})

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

  it('supports ssh+git:// remotes across identity, alias, port, and hosted-URL parsing', () => {
    const direct = 'ssh+git://git@github.com:443/stablyai/orca.git'
    const aliased = 'ssh+git://git@github-work:2222/stablyai/orca.git'

    expect(parseGitHubOwnerRepo(direct)).toEqual({ owner: 'stablyai', repo: 'orca' })
    expect(remoteUrlUsesSshTransport(aliased)).toBe(true)
    expect(rawSshTransportHost(aliased)).toBe('github-work')
    expect(gitHubSshConfigHostAlias(aliased)).toBe('github-work')
    expect(sshUrlPort(direct)).toBe(443)
    expect(sshUrlPort(aliased)).toBe(2222)
    expect(parseHostedRemote(direct)).toEqual({
      host: 'github.com',
      path: 'stablyai/orca',
      provider: 'github'
    })
  })

  it('supports bracketed SCP remotes with ports and IPv6 hosts across identity, alias, port, and hosted-URL parsing', () => {
    const direct = 'git@[ssh.github.com:443]:stablyai/orca.git'
    const bracketedUser = '[git@ssh.github.com:443]:stablyai/orca.git'
    const userless = '[ssh.github.com:443]:stablyai/orca.git'
    const aliased = 'git@[GitHub-Work:2222]:stablyai/orca.git'

    for (const remote of [direct, bracketedUser, userless]) {
      expect(parseGitHubOwnerRepo(remote), remote).toEqual({ owner: 'stablyai', repo: 'orca' })
      expect(remoteUrlUsesSshTransport(remote), remote).toBe(true)
      expect(sshUrlPort(remote), remote).toBe(443)
      expect(normalizeGitRemoteUrl(remote), remote).toBe('ssh.github.com/stablyai/orca')
      expect(parseHostedRemote(remote), remote).toEqual({
        host: 'github.com',
        path: 'stablyai/orca',
        provider: 'github'
      })
    }
    expect(remoteUrlUsesSshTransport(aliased)).toBe(true)
    expect(rawSshTransportHost(aliased)).toBe('GitHub-Work')
    expect(gitHubSshConfigHostAlias(aliased)).toBe('GitHub-Work')
    expect(sshUrlPort(aliased)).toBe(2222)
    expect(sshUrlPort('git@[2001:db8::1]:stablyai/orca.git')).toBeUndefined()

    expect(parseGitHubRemoteIdentity('git@[ssh.github.com:bad]:stablyai/orca.git')).toBeNull()
    expect(parseGitHubRemoteIdentity('git@[ssh.github.com/sub]:stablyai/orca.git')).toBeNull()
  })

  it('reads the host after the last @, as ssh does, and keeps domain users', () => {
    expect(normalizeGitRemoteUrl('CORP\\me@gitlab.example:team/repo')).toBe(
      'gitlab.example/team/repo'
    )
    expect(normalizeGitRemoteUrl('me@corp.com@gitlab.com:team/repo')).toBe('gitlab.com/team/repo')
    expect(parseGitHubOwnerRepo('github.com@evil.example:stablyai/orca')).toBeNull()
    expect(parseGitHubOwnerRepo('[git@github.com@evil.example:22]:stablyai/orca')).toBeNull()
    expect(rawSshTransportHost('git@ssh.dev.azure.com:v3/acme/My Project/App')).toBe(
      'ssh.dev.azure.com'
    )
  })
})

describe('scp-style remotes without a user', () => {
  it('keeps a userless Enterprise candidate and its SSH alias separate from github.com', () => {
    const remote = 'Git.Example.com:team/repo.git'
    expect(parseGitHubRemoteCandidate(remote)).toEqual({
      host: 'git.example.com',
      sshAlias: 'Git.Example.com',
      owner: 'team',
      repo: 'repo'
    })
    expect(parseGitHubOwnerRepo(remote)).toBeNull()
    expect(parseGitHubRemoteCandidate('gcrypt::team/repo.git')).toBeNull()
    expect(parseGitHubRemoteCandidate('C:/team/repo.git')).toBeNull()
  })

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
