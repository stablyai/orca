import { describe, expect, it } from 'vitest'
import { collectGhArgvHostSignals, explicitGhRepoHostname } from './gh-host-args'

describe('gh-host-args URL repo parsing', () => {
  it('extracts hostnames from URL-form --repo and -R arguments', () => {
    expect(
      explicitGhRepoHostname(['pr', 'view', '--repo', 'https://ghe.corp.example/owner/repo'])
    ).toBe('ghe.corp.example')
    expect(
      explicitGhRepoHostname(['pr', 'view', '--repo=https://ghe.corp.example/owner/repo'])
    ).toBe('ghe.corp.example')
    expect(explicitGhRepoHostname(['pr', 'view', '-Rhttps://ghe.corp.example/owner/repo'])).toBe(
      'ghe.corp.example'
    )
    expect(explicitGhRepoHostname(['pr', 'view', '-R=ghe.corp.example/owner/repo'])).toBe(
      'ghe.corp.example'
    )

    expect(
      collectGhArgvHostSignals(['pr', 'view', '--repo', 'https://GHE.corp.example/owner/repo'])
    ).toEqual(['ghe.corp.example'])
    expect(
      collectGhArgvHostSignals(['pr', 'view', '--repo=https://GHE.corp.example/owner/repo'])
    ).toEqual(['ghe.corp.example'])
    expect(
      collectGhArgvHostSignals(['pr', 'view', '-Rhttps://GHE.corp.example/owner/repo'])
    ).toEqual(['ghe.corp.example'])
  })
})
