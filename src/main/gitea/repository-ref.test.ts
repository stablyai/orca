import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  giteaApiBaseUrlForRepo,
  giteaAuthHeadersForBaseUrl,
  setGiteaApiBaseUrlResolver
} from './auth-config'
import { getGiteaRepoRef, parseGiteaRepoRef } from './repository-ref'

const sshHostnames = vi.hoisted(() => new Map<string, string>())
vi.mock('../github/repositories/github-ssh-host-alias-resolution', () => ({
  resolveSshConfigHostname: async (host: string) => {
    const hostname = sshHostnames.get(host) ?? host
    return { hostname, resolved: true }
  }
}))

beforeEach(() => {
  vi.stubEnv('ORCA_GITEA_API_BASE_URL', '')
})

afterEach(() => {
  setGiteaApiBaseUrlResolver(null)
  vi.unstubAllEnvs()
})

it('keeps explicit HTTP(S) remotes on their own instance despite a same-hostname Settings URL (STA-21868)', async () => {
  setGiteaApiBaseUrlResolver(() => 'http://gitea.example:4000')

  const portRef = parseGiteaRepoRef('http://gitea.example:3000/team/repo.git')
  expect(portRef?.explicitHttpRemote).toBe(true)
  expect(await giteaApiBaseUrlForRepo(portRef!)).toBe('http://gitea.example:3000/api/v1')

  setGiteaApiBaseUrlResolver(() => 'https://gitea.example/giteaB')
  const subpathRef = parseGiteaRepoRef('https://gitea.example/giteaA/team/repo.git')
  expect(await giteaApiBaseUrlForRepo(subpathRef!)).toBe('https://gitea.example/giteaA/api/v1')
})

it('still reroutes SSH and scp-like remotes, whose scheme, port, and subpath are inferred', async () => {
  setGiteaApiBaseUrlResolver(() => 'http://gitea.example:3000/sub')

  const scpRef = parseGiteaRepoRef('git@gitea.example:team/repo.git')
  expect(scpRef?.explicitHttpRemote).toBe(false)
  expect(await giteaApiBaseUrlForRepo(scpRef!)).toBe('http://gitea.example:3000/sub/api/v1')

  const sshRef = parseGiteaRepoRef('ssh://git@gitea.example:2222/team/repo.git')
  expect(sshRef?.explicitHttpRemote).toBe(false)
  expect(await giteaApiBaseUrlForRepo(sshRef!)).toBe('http://gitea.example:3000/sub/api/v1')

  const sshPlusGitRef = parseGiteaRepoRef('ssh+git://git@gitea.example:2222/team/repo.git')
  expect(sshPlusGitRef?.explicitHttpRemote).toBe(false)
  expect(await giteaApiBaseUrlForRepo(sshPlusGitRef!)).toBe('http://gitea.example:3000/sub/api/v1')

  const bracketedScpRef = parseGiteaRepoRef('git@[gitea.example:2222]:team/repo.git')
  expect(bracketedScpRef?.explicitHttpRemote).toBe(false)
  expect(await giteaApiBaseUrlForRepo(bracketedScpRef!)).toBe(
    'http://gitea.example:3000/sub/api/v1'
  )

  expect(parseGiteaRepoRef('git@[2001:db8::1]:team/repo.git')).toMatchObject({
    host: '[2001:db8::1]',
    webBaseUrl: 'https://[2001:db8::1]',
    apiBaseUrl: 'https://[2001:db8::1]/api/v1'
  })

  const otherHostRef = parseGiteaRepoRef('git@other.example:team/repo.git')
  expect(await giteaApiBaseUrlForRepo(otherHostRef!)).toBe('https://other.example/api/v1')
})

it('treats a Windows drive-path remote as a local path, not an scp-like host', () => {
  expect(parseGiteaRepoRef('C:/Users/me/repos/team/app.git')).toBeNull()
  expect(parseGiteaRepoRef('gitea.example:team/app.git')?.host).toBe('gitea.example')
})

it('reads an SSH config alias remote from the HostName it stands for', async () => {
  sshHostnames.set('gitea-work', 'gitea.example')
  sshHostnames.set('Gitea-Home', 'gitea.example')
  sshHostnames.set('codeberg-work', 'codeberg.org')
  sshHostnames.set('github-work', 'github.com')
  sshHostnames.set('gitea.example-work', 'gitea.example')
  sshHostnames.set('gitea.example', '192.168.1.20')
  sshHostnames.set('other.example', '192.168.1.21')
  setGiteaApiBaseUrlResolver(() => 'http://gitea.example:3000/sub')
  const repoPath = mkdtempSync(join(tmpdir(), 'orca-gitea-alias-'))
  const refFor = async (remote: string) => {
    execFileSync('git', ['-C', repoPath, 'remote', 'set-url', 'origin', remote])
    return getGiteaRepoRef(repoPath)
  }
  try {
    execFileSync('git', ['init', '-q', repoPath])
    execFileSync('git', ['-C', repoPath, 'remote', 'add', 'origin', 'git@gitea-work:team/repo.git'])

    const aliased = await getGiteaRepoRef(repoPath)
    expect(aliased).toMatchObject({ host: 'gitea.example', owner: 'team', repo: 'repo' })
    expect(await giteaApiBaseUrlForRepo(aliased!)).toBe('http://gitea.example:3000/sub/api/v1')

    expect(await refFor('git@Gitea-Home:team/repo.git')).toMatchObject({ host: 'gitea.example' })
    expect(await refFor('git@[Gitea-Home:2222]:team/repo.git')).toMatchObject({
      host: 'gitea.example'
    })
    expect(await refFor('ssh://git@codeberg-work/team/repo.git')).toMatchObject({
      host: 'codeberg.org',
      webBaseUrl: 'https://codeberg.org'
    })
    expect(await refFor('git@github-work:team/repo.git')).toBeNull()
    expect(await refFor('https://gitea-work/team/repo.git')).toMatchObject({ host: 'gitea-work' })
    expect(await refFor('git@gitea.example-work:team/repo.git')).toMatchObject({
      host: 'gitea.example'
    })

    // A real server name whose HostName is an SSH-only LAN address keeps its web address.
    const direct = await refFor('git@gitea.example:team/repo.git')
    expect(direct).toMatchObject({ host: 'gitea.example' })
    expect(await giteaApiBaseUrlForRepo(direct!)).toBe('http://gitea.example:3000/sub/api/v1')
    expect(await refFor('git@other.example:team/repo.git')).toMatchObject({ host: 'other.example' })
  } finally {
    rmSync(repoPath, { recursive: true, force: true })
  }
})

it('scopes Gitea auth headers to the configured base-path prefix on the same origin', () => {
  const subpathConfig = {
    apiBaseUrl: 'https://git.example.com/gitea/api/v1',
    apiBaseUrlFromEnv: false,
    token: 'secret-token'
  }
  expect(giteaAuthHeadersForBaseUrl('https://git.example.com/gitea/api/v1', subpathConfig)).toEqual(
    { Authorization: 'token secret-token' }
  )
  expect(
    giteaAuthHeadersForBaseUrl('https://git.example.com/gitea/sub/api/v1', subpathConfig)
  ).toEqual({ Authorization: 'token secret-token' })
  expect(giteaAuthHeadersForBaseUrl('https://git.example.com/other/api/v1', subpathConfig)).toEqual(
    {}
  )
  expect(
    giteaAuthHeadersForBaseUrl('https://git.example.com/gitea2/api/v1', subpathConfig)
  ).toEqual({})
  expect(giteaAuthHeadersForBaseUrl('https://git.example.com/api/v1', subpathConfig)).toEqual({})
  expect(
    giteaAuthHeadersForBaseUrl('https://git.example.com/gitea/%2e%2e/other/api/v1', subpathConfig)
  ).toEqual({})

  const rootConfig = {
    apiBaseUrl: 'https://git.example.com/api/v1',
    apiBaseUrlFromEnv: false,
    token: 'root-token'
  }
  expect(giteaAuthHeadersForBaseUrl('https://git.example.com/api/v1', rootConfig)).toEqual({
    Authorization: 'token root-token'
  })
  expect(giteaAuthHeadersForBaseUrl('https://git.example.com/gitea/api/v1', rootConfig)).toEqual({
    Authorization: 'token root-token'
  })
})

it('rejects mirror-proxy remotes but keeps a Gitea served under a subpath', () => {
  for (const path of [
    'https://github.com',
    'https%3A%2F%2Fgithub.com',
    'ssh+git://github.com',
    'github.com',
    'https://internal.example',
    '%FF/https%3A/internal.example',
    '%FF/github%2Ecom'
  ]) {
    expect(parseGiteaRepoRef(`https://proxy.example/${path}/org/repo.git`), path).toBeNull()
  }
  for (const url of [
    'https://proxy.example/https%3A%2F%2Finternal.example%2Forg/repo.git',
    'https://proxy.example/%FF/https%3A%2F%2Finternal.example%2Forg/repo.git',
    'https://proxy.example/github.com%2Forg/repo.git',
    'https://proxy.example/org/https%3A%2F%2Finternal.example%2Fteam%2Frepo.git',
    'ssh://git@proxy.example/https%3A%2F%2Finternal.example%2Forg/repo.git',
    'git@proxy.example:%FF/https%3A/internal.example/org/repo.git'
  ]) {
    expect(parseGiteaRepoRef(url), url).toBeNull()
  }
  expect(parseGiteaRepoRef('https://gitea.example/gitea/team/repo.git')?.apiBaseUrl).toBe(
    'https://gitea.example/gitea/api/v1'
  )
  expect(parseGiteaRepoRef('https://gitea.example/team/repo.git')?.apiBaseUrl).toBe(
    'https://gitea.example/api/v1'
  )
  expect(parseGiteaRepoRef('https://gitea.example/github.com/repo.git')).toMatchObject({
    host: 'gitea.example',
    owner: 'github.com',
    repo: 'repo',
    apiBaseUrl: 'https://gitea.example/api/v1'
  })
})
