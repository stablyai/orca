import { describe, expect, it } from 'vitest'
import { parseSshConfig } from './ssh-config-parser'
import { matchesSshHostGlob } from './ssh-host-glob'

describe('matchesSshHostGlob', () => {
  it.each([
    ['*', '', true],
    ['', 'web', false],
    ['web?', 'web1', true],
    ['web?', 'web', false],
    ['*.corp', 'db.corp', true],
    ['*.corp', 'dbxcorp', false],
    ['*ab', 'aab', true],
    ['a*b*', 'axxbyy', true],
    ['a*b', 'abc', false],
    ['[10.0.0.*]:2200', '[10.0.0.7]:2200', true],
    ['Web*', 'web1', false]
  ])('matches "%s" against "%s": %s', (pattern, candidate, expected) => {
    expect(matchesSshHostGlob(pattern, candidate)).toBe(expected)
  })

  it('parses a config whose many-star pattern almost matches a long alias without stalling', () => {
    const alias = `${'a'.repeat(60)}c`
    const started = performance.now()
    const hosts = parseSshConfig(`Host ${alias}\nHost ${'*a'.repeat(8)}*b\n  User never\n`)

    expect(hosts).toEqual([{ host: alias }])
    expect(performance.now() - started).toBeLessThan(1000)
  })
})
