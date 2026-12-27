import { expect, it } from 'vitest'
import { parseBitbucketRepoRef } from './repository-ref'

it('reads the workspace and repository from a cloned Bitbucket web page URL', () => {
  expect(parseBitbucketRepoRef('https://bitbucket.org/atlassian/aui/src/master/')).toEqual({
    workspace: 'atlassian',
    repoSlug: 'aui'
  })
})

it('accepts the www.bitbucket.org alias in HTTPS and SCP-style remotes', () => {
  for (const remote of [
    'https://www.bitbucket.org/atlassian/aui.git',
    'git@www.bitbucket.org:atlassian/aui.git'
  ]) {
    expect(parseBitbucketRepoRef(remote), remote).toEqual({
      workspace: 'atlassian',
      repoSlug: 'aui'
    })
  }
})
