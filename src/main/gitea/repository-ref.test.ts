import { afterEach, expect, it } from 'vitest'

import { parseBitbucketRepoRef } from '../bitbucket/repository-ref'
import { giteaApiBaseUrlForRepo, setGiteaApiBaseUrlResolver } from './auth-config'
import { parseGiteaRepoRef } from './repository-ref'

afterEach(() => {
  setGiteaApiBaseUrlResolver(null)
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

  const otherHostRef = parseGiteaRepoRef('git@other.example:team/repo.git')
  expect(await giteaApiBaseUrlForRepo(otherHostRef!)).toBe('https://other.example/api/v1')
})

it('treats a Windows drive-path remote as a local path, not an scp-like host', () => {
  expect(parseGiteaRepoRef('C:/Users/me/repos/team/app.git')).toBeNull()
  expect(parseGiteaRepoRef('gitea.example:team/app.git')?.host).toBe('gitea.example')
})

it.each(['ssh://git@altssh.bitbucket.org:443/ws/repo.git', 'git@altssh.bitbucket.org:ws/repo.git'])(
  'leaves Bitbucket SSH-over-443 remote %s to Bitbucket instead of claiming it as Gitea',
  (altsshRemote) => {
    expect(parseBitbucketRepoRef(altsshRemote)).toEqual({ workspace: 'ws', repoSlug: 'repo' })
    expect(parseGiteaRepoRef(altsshRemote)).toBeNull()
  }
)
