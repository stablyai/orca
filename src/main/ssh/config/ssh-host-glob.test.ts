import { describe, expect, it } from 'vitest'
import { compileSshHostGlob, matchesSshHostGlobBytes } from './ssh-host-glob'

describe('compiled SSH Host patterns', () => {
  it.each([
    ['web.example.com', '*.example.com', true],
    ['web.example.org', '*.example.com', false],
    ['example.com', '*.example.com', false],
    ['web1', 'web?', true],
    ['ü', '?', false],
    ['ü', '??', true],
    ['ü猫', '?猫', false],
    ['ü猫', '??猫', true],
    ['web', 'web?', false],
    ['web12', 'w*1?', true],
    ['web12', 'w*1', false],
    ['a.b.c', '*.*', true],
    ['abc', 'abc', true],
    ['abc', 'ab', false],
    ['', '*', true],
    ['', '**', true],
    ['', '?', false],
    ['', '', true],
    ['Web', 'web', false],
    ['ip-10-1-2-3.us-east-1.compute.internal', 'ip-10-*-3.us-*.compute.*', true],
    ['ip-10-1-2-4.us-east-1.compute.internal', 'ip-10-*-3.us-*.compute.*', false],
    // The head and the tail may not share characters.
    ['aba', 'ab*ba', false],
    ['abba', 'ab*ba', true],
    // Each middle run must fit before the tail.
    ['axbxc', '*x*xc', true],
    ['axc', '*x*xc', false],
    ['abcab', 'a*?b', true],
    ['ab', 'a*?b', false]
  ])('%s against %s is %s', (text, pattern, expected) => {
    expect(
      matchesSshHostGlobBytes(Buffer.from(text).toString('latin1'), compileSshHostGlob(pattern))
    ).toBe(expected)
  })
})
