import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'

const { releaseRepoOverride, macTeamIdOverride } = createRequire(import.meta.url)(
  './release-distribution.cjs'
)

describe('release distribution overrides', () => {
  it('accepts only a bare owner/repo as the release repo', () => {
    expect(releaseRepoOverride({})).toBeNull()
    expect(releaseRepoOverride({ ORCA_RELEASE_REPO: '' })).toBeNull()
    expect(releaseRepoOverride({ ORCA_RELEASE_REPO: 'acme/orca.fork' })).toBe('acme/orca.fork')
    for (const value of ['https://github.com/acme/orca', 'acme/orca/releases', 'acme/..', 'a/b"']) {
      expect(() => releaseRepoOverride({ ORCA_RELEASE_REPO: value })).toThrow(/ORCA_RELEASE_REPO/)
    }
  })

  it('never turns an empty or malformed team ID into a skipped signature check', () => {
    expect(macTeamIdOverride({ ORCA_MAC_TEAM_ID: '' })).toBeNull()
    expect(macTeamIdOverride({ ORCA_MAC_TEAM_ID: 'ABCDE12345' })).toBe('ABCDE12345')
    expect(() => macTeamIdOverride({ ORCA_MAC_TEAM_ID: 'abcde12345' })).toThrow(/ORCA_MAC_TEAM_ID/)
  })
})
