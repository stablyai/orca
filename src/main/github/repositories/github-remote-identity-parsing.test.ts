import { describe, expect, it } from 'vitest'
import { parseGitHubOwnerRepo } from './github-remote-identity-parsing'

describe('parseGitHubOwnerRepo', () => {
  it('reads a Teleport git remote as the GitHub repository it names', () => {
    expect(parseGitHubOwnerRepo('teleport://github.com/gravitational/teleport.git')).toEqual({
      owner: 'gravitational',
      repo: 'teleport'
    })
  })
})
