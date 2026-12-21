import { describe, expect, it } from 'vitest'
import { parseAtomGitRepoRef } from './repository-ref'

describe('parseAtomGitRepoRef', () => {
  it('parses https remotes', () => {
    const ref = parseAtomGitRepoRef('https://atomgit.com/JaneConan/demo.git')
    expect(ref).toEqual({
      host: 'atomgit.com',
      owner: 'JaneConan',
      repo: 'demo',
      apiBaseUrl: 'https://atomgit.com/api/v5',
      webBaseUrl: 'https://atomgit.com',
      explicitHttpRemote: true
    })
  })

  it('parses ssh remotes onto the https web base', () => {
    const ref = parseAtomGitRepoRef('git@atomgit.com:JaneConan/demo.git')
    expect(ref?.owner).toBe('JaneConan')
    expect(ref?.repo).toBe('demo')
    expect(ref?.apiBaseUrl).toBe('https://atomgit.com/api/v5')
    expect(ref?.explicitHttpRemote).toBe(false)
  })

  it('rejects other forges', () => {
    expect(parseAtomGitRepoRef('https://github.com/JaneConan/demo.git')).toBeNull()
    expect(parseAtomGitRepoRef('https://gitee.com/JaneConan/demo.git')).toBeNull()
    expect(parseAtomGitRepoRef('https://codeberg.org/JaneConan/demo.git')).toBeNull()
  })

  it('rejects local paths and paths without owner/repo', () => {
    expect(parseAtomGitRepoRef('/Users/dev/demo')).toBeNull()
    expect(parseAtomGitRepoRef('https://atomgit.com/only-owner')).toBeNull()
  })

  it('keeps nested namespace paths on the last two segments', () => {
    const ref = parseAtomGitRepoRef('https://atomgit.com/org/team/demo.git')
    expect(ref?.owner).toBe('team')
    expect(ref?.repo).toBe('demo')
  })
})
