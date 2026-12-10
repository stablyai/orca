import { describe, expect, it } from 'vitest'
import {
  buildWebOrigin,
  parseRemoteRepo,
  resolveGitHostWebScheme
} from './source-control/review/remote-repo'

describe('resolveGitHostWebScheme', () => {
  it('defaults to https', () => {
    expect(resolveGitHostWebScheme('gitlab.company.test', undefined)).toBe('https')
    expect(resolveGitHostWebScheme('gitlab.company.test', undefined, {})).toBe('https')
  })

  it('honors an explicit host override', () => {
    expect(
      resolveGitHostWebScheme('gitlab.company.test', undefined, {
        'gitlab.company.test': 'http'
      })
    ).toBe('http')
  })

  it('matches a bare hostname key when the remote uses a transport port', () => {
    expect(
      resolveGitHostWebScheme('gitlab.company.test', 2222, { 'gitlab.company.test': 'http' })
    ).toBe('http')
    expect(
      resolveGitHostWebScheme('gitlab.company.test', 2222, {
        'gitlab.company.test:2222': 'https',
        'gitlab.company.test': 'http'
      })
    ).toBe('https')
  })
})

describe('buildWebOrigin', () => {
  it('keeps http(s) remote schemes and ports', () => {
    expect(buildWebOrigin('http:', 'gitlab.company.test:8080', 'gitlab.company.test')).toBe(
      'http://gitlab.company.test:8080'
    )
    expect(buildWebOrigin('https:', 'gitlab.com', 'gitlab.com')).toBe('https://gitlab.com')
  })

  it('defaults ssh remotes to https', () => {
    expect(buildWebOrigin('ssh:', 'git@host:2222', 'gitlab.company.test')).toBe(
      'https://gitlab.company.test'
    )
  })

  it('uses http for ssh remotes when the host is overridden', () => {
    expect(
      buildWebOrigin('ssh:', 'git@host:2222', 'gitlab.company.test', {
        'gitlab.company.test': 'http'
      })
    ).toBe('http://gitlab.company.test')
  })
})

describe('parseRemoteRepo web scheme', () => {
  it('builds https web URLs for ssh remotes by default', () => {
    expect(
      parseRemoteRepo('ssh://git@gitlab.company.test:2222/group/sub/orca.git', 'gitlab')
    ).toMatchObject({
      webBaseUrl: 'https://gitlab.company.test/group/sub/orca',
      provider: 'gitlab'
    })
  })

  it('builds http web URLs for ssh remotes when the host override is http', () => {
    expect(
      parseRemoteRepo('ssh://git@gitlab.company.test:2222/group/sub/orca.git', 'gitlab', {
        webSchemeByHost: { 'gitlab.company.test': 'http' }
      })
    ).toMatchObject({
      webBaseUrl: 'http://gitlab.company.test/group/sub/orca',
      provider: 'gitlab'
    })
  })

  it('applies the override to scp-style remotes', () => {
    expect(
      parseRemoteRepo('git@gitlab.company.test:group/sub/orca.git', 'gitlab', {
        webSchemeByHost: { 'gitlab.company.test': 'http' }
      })
    ).toMatchObject({
      webBaseUrl: 'http://gitlab.company.test/group/sub/orca'
    })
  })

  it('matches a port-qualified override key against the ssh remote host', () => {
    expect(
      parseRemoteRepo('ssh://git@gitlab.company.test:2222/group/sub/orca.git', 'gitlab', {
        webSchemeByHost: { 'gitlab.company.test:2222': 'http' }
      })
    ).toMatchObject({
      webBaseUrl: 'http://gitlab.company.test/group/sub/orca'
    })
  })

  it('honors the web scheme for Azure DevOps ssh v3 remotes', () => {
    expect(
      parseRemoteRepo('git@ssh.dev.azure.com:v3/myorg/MyProject/MyRepo', 'azure-devops', {
        webSchemeByHost: { 'dev.azure.com': 'http' }
      })
    ).toMatchObject({
      provider: 'azure-devops',
      webBaseUrl: 'http://dev.azure.com/myorg/MyProject/_git/MyRepo'
    })
    expect(
      parseRemoteRepo('ssh://git@ssh.dev.azure.com/v3/myorg/MyProject/MyRepo', 'azure-devops', {
        webSchemeByHost: { 'dev.azure.com': 'http' }
      })
    ).toMatchObject({
      provider: 'azure-devops',
      webBaseUrl: 'http://dev.azure.com/myorg/MyProject/_git/MyRepo'
    })
  })

  it('still prefers the remote scheme for http remotes even when an override exists', () => {
    expect(
      parseRemoteRepo('http://gitlab.company.test:8080/group/sub/orca.git', 'gitlab', {
        webSchemeByHost: { 'gitlab.company.test': 'https' }
      })
    ).toMatchObject({
      webBaseUrl: 'http://gitlab.company.test:8080/group/sub/orca'
    })
  })
})
