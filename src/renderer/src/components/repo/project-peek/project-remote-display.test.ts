import { describe, expect, it } from 'vitest'
import { getProjectRemoteDisplay } from './project-remote-display'

function webUrlFor(remoteUrl: string): string | null | undefined {
  return getProjectRemoteDisplay({
    gitRemoteIdentity: { canonicalKey: 'unused', remoteName: 'origin', remoteUrl }
  })?.webUrl
}

describe('getProjectRemoteDisplay', () => {
  it('keeps the http(s) remote scheme and port but never its credentials', () => {
    expect(webUrlFor('http://token@git.example.lan:3500/acme/widgets.git')).toBe(
      'http://git.example.lan:3500/acme/widgets'
    )
    expect(webUrlFor('https://user:secret@gitlab.example.com:8929/group/team/repo.git')).toBe(
      'https://gitlab.example.com:8929/group/team/repo'
    )
  })

  it('does not link a dotless SSH host, which can be just a Host alias', () => {
    expect(webUrlFor('git@github-work:acme/widgets.git')).toBeNull()
    expect(webUrlFor('ssh://git@gitlab-work/group/repo.git')).toBeNull()
    expect(webUrlFor('http://nas:3000/acme/widgets.git')).toBe('http://nas:3000/acme/widgets')
    expect(
      getProjectRemoteDisplay({
        gitRemoteIdentity: {
          canonicalKey: 'unused',
          remoteName: 'origin',
          remoteUrl: 'git@gitlab-work:group/repo.git',
          webOrigin: 'https://gitlab.example.com'
        }
      })?.webUrl
    ).toBe('https://gitlab.example.com/group/repo')
  })
})
