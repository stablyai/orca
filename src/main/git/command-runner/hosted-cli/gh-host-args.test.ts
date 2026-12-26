import { describe, expect, it } from 'vitest'
import {
  applyGhHostToArgs,
  collectGhArgvHostSignals,
  explicitGhHostname,
  explicitGhRepoHostname
} from './gh-host-args'

describe('gh-host-args', () => {
  it('extracts hosts from URL and SCP --repo/-R forms for bound-account checks and scope routing', () => {
    const cases: [string[], string][] = [
      [['pr', 'view', '1', '--repo', 'https://GHE.Example.com/org/repo'], 'ghe.example.com'],
      [['pr', 'view', '1', '--repo=https://ghe.example.com:8443/org/repo'], 'ghe.example.com:8443'],
      [['pr', 'view', '1', '-R', 'ssh://git@ghe.example.com:22/org/repo.git'], 'ghe.example.com'],
      [
        ['pr', 'view', '1', '-R', 'ssh://git@ghe.example.com:2222/org/repo.git'],
        'ghe.example.com:2222'
      ],
      [['pr', 'view', '1', '-R=git@ghe.example.com:org/repo.git'], 'ghe.example.com'],
      [['pr', 'view', '1', '-Rhttps://ghe.example.com/org/repo'], 'ghe.example.com'],
      [['pr', 'view', '1', '-R', 'ghe.example.com/org/repo'], 'ghe.example.com']
    ]

    for (const [args, expectedHost] of cases) {
      expect(explicitGhRepoHostname(args)?.toLowerCase()).toBe(expectedHost)
      expect(collectGhArgvHostSignals(args)).toEqual([expectedHost])
    }
  })

  it('keeps SCP and URL --repo values intact while qualifying bare OWNER/REPO shorthand', () => {
    expect(applyGhHostToArgs(['pr', 'view', '1', '--repo', 'org/repo'], 'github.com')).toEqual([
      'pr',
      'view',
      '1',
      '--repo',
      'github.com/org/repo'
    ])

    expect(
      applyGhHostToArgs(
        ['pr', 'view', '1', '--repo', 'git@ghe.example.com:org/repo.git'],
        'github.com'
      )
    ).toEqual(['pr', 'view', '1', '--repo', 'git@ghe.example.com:org/repo.git'])

    expect(
      applyGhHostToArgs(
        ['pr', 'view', '1', '--repo=https://ghe.example.com/org/repo'],
        'github.com'
      )
    ).toEqual(['pr', 'view', '1', '--repo=https://ghe.example.com/org/repo'])
  })

  it('stops parsing host and repo flags after the -- option terminator', () => {
    const afterSeparator = [
      'issue',
      'create',
      '--',
      '--repo',
      'https://ghe.example.com/org/repo',
      '--hostname',
      'ghe.example.com'
    ]
    expect(applyGhHostToArgs(afterSeparator, 'github.com')).toEqual(afterSeparator)
    expect(explicitGhHostname(afterSeparator)).toBeUndefined()
    expect(explicitGhRepoHostname(afterSeparator)).toBeUndefined()
    expect(collectGhArgvHostSignals(afterSeparator)).toEqual([])
  })
})
