import { describe, expect, it } from 'vitest'
import { parseBitbucketRepoRef } from './repository-ref'

describe('parseBitbucketRepoRef', () => {
  it('extracts workspace and repoSlug from leading path segments including Bitbucket web URLs', () => {
    expect(parseBitbucketRepoRef('https://bitbucket.org/acme/widget.git')).toEqual({
      workspace: 'acme',
      repoSlug: 'widget'
    })
    expect(parseBitbucketRepoRef('git@bitbucket.org:acme/widget.git')).toEqual({
      workspace: 'acme',
      repoSlug: 'widget'
    })
    expect(parseBitbucketRepoRef('ssh://git@altssh.bitbucket.org:443/acme/widget.git')).toEqual({
      workspace: 'acme',
      repoSlug: 'widget'
    })
    expect(parseBitbucketRepoRef('https://bitbucket.org/acme/widget/pull-requests/12')).toEqual({
      workspace: 'acme',
      repoSlug: 'widget'
    })
    expect(parseBitbucketRepoRef('https://bitbucket.org/acme/widget/src/main')).toEqual({
      workspace: 'acme',
      repoSlug: 'widget'
    })
  })

  it('rejects non-Git protocols and dot path segments', () => {
    expect(parseBitbucketRepoRef('javascript://bitbucket.org/acme/widget')).toBeNull()
    expect(parseBitbucketRepoRef('ftp://bitbucket.org/acme/widget')).toBeNull()
    expect(parseBitbucketRepoRef('file://bitbucket.org/acme/widget')).toBeNull()
    expect(parseBitbucketRepoRef('git@bitbucket.org:../widget.git')).toBeNull()
    expect(parseBitbucketRepoRef('git@bitbucket.org:acme/..')).toBeNull()
    expect(parseBitbucketRepoRef('https://bitbucket.org/acme/../widget/src/main')).toBeNull()
    expect(parseBitbucketRepoRef('https://bitbucket.org/acme/%2e%2e/widget')).toBeNull()
    expect(parseBitbucketRepoRef('https://bitbucket.org/./acme/widget')).toBeNull()
    expect(parseBitbucketRepoRef('https://bitbucket.org/%2e/acme/widget')).toBeNull()
    expect(parseBitbucketRepoRef('https://bitbucket.org?next=/acme/widget')).toBeNull()
  })
})
