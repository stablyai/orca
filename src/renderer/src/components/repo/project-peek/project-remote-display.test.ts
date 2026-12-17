import { describe, expect, it } from 'vitest'
import { getProjectRemoteDisplay } from './project-remote-display'

function webUrlFor(remoteUrl: string): string | null | undefined {
  return getProjectRemoteDisplay({
    gitRemoteIdentity: { canonicalKey: 'unused', remoteName: 'origin', remoteUrl }
  })?.webUrl
}

describe('getProjectRemoteDisplay', () => {
  it('uses the configured http scheme for an ssh self-hosted remote', () => {
    expect(
      getProjectRemoteDisplay(
        {
          gitRemoteIdentity: {
            canonicalKey: 'unused',
            remoteName: 'origin',
            remoteUrl: 'ssh://git@gitlab.company.test:2222/group/sub/orca.git'
          }
        },
        { 'gitlab.company.test': 'http' }
      )?.webUrl
    ).toBe('http://gitlab.company.test/group/sub/orca')
  })

  it('uses the configured http scheme for a GitHub-style ssh remote', () => {
    expect(
      getProjectRemoteDisplay(
        {
          gitRemoteIdentity: {
            canonicalKey: 'unused',
            remoteName: 'origin',
            remoteUrl: 'git@ghe.example:owner/repo.git'
          }
        },
        { 'ghe.example': 'http' }
      )?.webUrl
    ).toBe('http://ghe.example/owner/repo')
  })

  it('prefers a port-qualified override for a GitHub-style ssh remote', () => {
    expect(
      getProjectRemoteDisplay(
        {
          gitRemoteIdentity: {
            canonicalKey: 'unused',
            remoteName: 'origin',
            remoteUrl: 'ssh://git@ghe.example:2222/owner/repo.git'
          }
        },
        { 'ghe.example': 'https', 'ghe.example:2222': 'http' }
      )?.webUrl
    ).toBe('http://ghe.example/owner/repo')
  })

  it('keeps https for an explicit https GitHub-style remote despite an http override', () => {
    expect(
      getProjectRemoteDisplay(
        {
          gitRemoteIdentity: {
            canonicalKey: 'unused',
            remoteName: 'origin',
            remoteUrl: 'https://ghe.example/owner/repo.git'
          }
        },
        { 'ghe.example': 'http' }
      )?.webUrl
    ).toBe('https://ghe.example/owner/repo')
  })

  it('preserves explicit https when a GitHub SSH alias normalizes to the canonical host', () => {
    expect(
      getProjectRemoteDisplay(
        {
          gitRemoteIdentity: {
            canonicalKey: 'unused',
            remoteName: 'origin',
            remoteUrl: 'https://ssh.github.com/owner/repo.git'
          }
        },
        { 'github.com': 'http' }
      )?.webUrl
    ).toBe('https://github.com/owner/repo')
  })

  it('does not link a GitHub avatar identity to a different remote host', () => {
    expect(
      getProjectRemoteDisplay({
        repoIcon: { type: 'image', source: 'github', label: 'owner/repo', src: 'avatar' },
        gitRemoteIdentity: {
          canonicalKey: 'unused',
          remoteName: 'origin',
          remoteUrl: 'https://attacker.example/owner/repo.git'
        }
      })?.webUrl
    ).toBe('https://github.com/owner/repo')
  })

  it('keeps the http(s) remote scheme and port but never its credentials', () => {
    expect(webUrlFor('http://token@git.example.lan:3500/acme/widgets.git')).toBe(
      'http://git.example.lan:3500/acme/widgets'
    )
    expect(webUrlFor('https://user:secret@gitlab.example.com:8929/group/team/repo.git')).toBe(
      'https://gitlab.example.com:8929/group/team/repo'
    )
  })

  it('keeps the scheme and port of an explicit http GitHub-style remote', () => {
    expect(
      getProjectRemoteDisplay({
        gitRemoteIdentity: {
          canonicalKey: 'unused',
          remoteName: 'origin',
          remoteUrl: 'http://ghe.example:8080/owner/repo.git'
        }
      })?.webUrl
    ).toBe('http://ghe.example:8080/owner/repo')
  })

  it('applies the configured scheme when the ssh path is percent-encoded', () => {
    expect(
      getProjectRemoteDisplay(
        {
          gitRemoteIdentity: {
            canonicalKey: 'unused',
            remoteName: 'origin',
            remoteUrl: 'ssh://git@ghe.example/owner/my%2Drepo.git'
          }
        },
        { 'ghe.example': 'http' }
      )?.webUrl
    ).toBe('http://ghe.example/owner/my-repo')
  })

  it('falls back to the GitHub identity when the remote host is an invalid URL origin', () => {
    expect(webUrlFor('git@ghe.[work]:owner/repo.git')).toBe('https://ghe.[work]/owner/repo')
  })

  it('compares Unicode GitHub Enterprise hosts in canonical URL form', () => {
    expect(
      getProjectRemoteDisplay(
        {
          gitRemoteIdentity: {
            canonicalKey: 'unused',
            remoteName: 'origin',
            remoteUrl: 'git@ghe.bücher.example:owner/repo.git'
          }
        },
        { 'ghe.bücher.example': 'http' }
      )?.webUrl
    ).toBe('http://ghe.bücher.example/owner/repo')
  })

  it('keeps an explicit HTTP port 443 when comparing the provider identity host', () => {
    expect(webUrlFor('http://ghe.example:443/owner/repo.git')).toBe(
      'http://ghe.example:443/owner/repo'
    )
  })
})
