import { expect, it } from 'vitest'
import { parseBitbucketRepoRef } from './repository-ref'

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
