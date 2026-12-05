import { describe, expect, it } from 'vitest'
import { nativeChatGitHubReferenceLinks } from './native-chat-github-reference-links'

const links = (linkBare: boolean, remoteKey = 'acme/app') =>
  nativeChatGitHubReferenceLinks({ linkBare, bareKey: remoteKey, bareKeyMissing: false, remoteKey })

describe('nativeChatGitHubReferenceLinks', () => {
  it('points bare #123 at the project repo when the setting is on', () => {
    expect(links(true)).toEqual({
      referenceRepo: { owner: 'acme', repo: 'app' },
      linkQualifiedGitHubReferences: false
    })
  })

  it('leaves bare #123 as text and still links owner/repo#123 when the setting is off', () => {
    expect(links(false)).toEqual({ referenceRepo: null, linkQualifiedGitHubReferences: true })
  })

  it('does not link owner/repo#123 to github.com for a GitHub Enterprise project', () => {
    expect(links(false, 'github.example.com/acme/app').linkQualifiedGitHubReferences).toBe(false)
  })
})
