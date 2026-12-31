import { describe, expect, it } from 'vitest'
import { explicitGhRepoHostname } from './gh-host-args'

describe('explicitGhRepoHostname', () => {
  it('reads the host from attached -R forms', () => {
    expect(explicitGhRepoHostname(['pr', 'list', '-Rghe.example.com/owner/repo'])).toBe(
      'ghe.example.com'
    )
    expect(explicitGhRepoHostname(['pr', 'list', '-R=ghe.example.com/owner/repo'])).toBe(
      'ghe.example.com'
    )
  })

  it('still reads separated and --repo= forms', () => {
    expect(explicitGhRepoHostname(['pr', 'list', '-R', 'ghe.example.com/owner/repo'])).toBe(
      'ghe.example.com'
    )
    expect(explicitGhRepoHostname(['pr', 'list', '--repo=ghe.example.com/owner/repo'])).toBe(
      'ghe.example.com'
    )
  })

  it('ignores bare OWNER/REPO values', () => {
    expect(explicitGhRepoHostname(['pr', 'list', '-Rowner/repo'])).toBeUndefined()
  })
})
