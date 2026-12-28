import { expect, it, vi } from 'vitest'
import { findOwnedBranchPullRequest } from './branch-pull-request-source'
import {
  getBitbucketRepoRef,
  parseBitbucketRepoRef,
  resolveBitbucketRepoRef
} from './repository-ref'

vi.mock('../git/remotes/remote-url-probe', () => ({
  readRemoteUrl: async () => 'git@BB-Work:team/widget.git'
}))
vi.mock('../github/client/lookup/tracked-upstream-branch', () => ({
  getReviewBranchSource: async () => ({ urls: ['ssh://git@BB-Work:443/Fork/widget.git'] })
}))
vi.mock('../github/repositories/github-ssh-host-alias-resolution', () => ({
  resolveSshConfigHostname: async (host: string, context: { wslDistro?: string }) => ({
    hostname:
      context.wslDistro === 'Ubuntu' && ['BB-Work', 'C', 'bb-web', 'github.com'].includes(host)
        ? 'altssh.bitbucket.org'
        : host
  })
}))

it('reads the workspace and repository from a cloned Bitbucket web page URL', () => {
  expect(parseBitbucketRepoRef('https://bitbucket.org/atlassian/aui/src/master/')).toEqual({
    workspace: 'atlassian',
    repoSlug: 'aui'
  })
})

it.each(['https://www.bitbucket.org/atlassian/aui.git', 'git@www.bitbucket.org:atlassian/aui.git'])(
  'resolves the public www.bitbucket.org remote alias %s',
  (wwwRemote) => {
    expect(parseBitbucketRepoRef(wwwRemote)).toEqual({ workspace: 'atlassian', repoSlug: 'aui' })
  }
)

it('resolves case-sensitive SSH aliases only for eligible Bitbucket remotes', async () => {
  const context = { repoPath: '/repo', wslDistro: 'Ubuntu' }
  expect(await getBitbucketRepoRef('/repo', null, { wslDistro: 'Ubuntu' })).toEqual({
    workspace: 'team',
    repoSlug: 'widget'
  })
  expect(await resolveBitbucketRepoRef('https://bb-web/team/widget.git', context)).toBeNull()
  expect(await resolveBitbucketRepoRef('C:/team/widget.git', context)).toBeNull()
  expect(await resolveBitbucketRepoRef('git@github.com:team/widget.git', context)).toBeNull()
  expect(await resolveBitbucketRepoRef('file://bitbucket.org/team/widget.git', context)).toBeNull()
})

it('matches a fork through its push alias only in the runtime that resolves it', async () => {
  const readNewest = async () =>
    ['other/widget', 'fork/widget'].map((full_name) => ({
      state: 'OPEN',
      source: { repository: { full_name } },
      destination: { repository: { full_name: 'team/widget' } }
    }))
  const lookup = (wslDistro: string) =>
    findOwnedBranchPullRequest(readNewest, {
      repoPath: '/repo',
      branchName: 'fix',
      localGitOptions: { wslDistro }
    })
  expect((await lookup('Ubuntu'))?.source?.repository?.full_name).toBe('fork/widget')
  expect(await lookup('Debian')).toBeNull()
})
