import { describe, expect, it } from 'vitest'
import { matchesChromiumPattern } from './chromium-match-pattern'

describe('matchesChromiumPattern', () => {
  it('reads ? as zero or one character', () => {
    expect(matchesChromiumPattern('Inbox (7)', 'Inbox (?)')).toBe(true)
    expect(matchesChromiumPattern('Inbox ()', 'Inbox (?)')).toBe(true)
    expect(matchesChromiumPattern('Inbox (12)', 'Inbox (?)')).toBe(false)
    expect(matchesChromiumPattern('Mood: 😀', 'Mood: ?')).toBe(true)
  })

  it('reads a backslash as escaping the next character', () => {
    expect(matchesChromiumPattern('What is Orca?', 'What is Orca\\?')).toBe(true)
    expect(matchesChromiumPattern('What is Orca', 'What is Orca\\?')).toBe(false)
    expect(matchesChromiumPattern('Price: 5*3', 'Price: 5\\*3')).toBe(true)
    expect(matchesChromiumPattern('Price: 513', 'Price: 5\\*3')).toBe(false)
    expect(matchesChromiumPattern('', '\\')).toBe(true)
    expect(matchesChromiumPattern('a', '*\\')).toBe(true)
    expect(matchesChromiumPattern('aa', '*\\a\\')).toBe(true)
    expect(matchesChromiumPattern('ab', '*\\a\\')).toBe(false)
  })

  it('reads * as any run of characters', () => {
    expect(matchesChromiumPattern('Inbox (12) - Mail', 'Inbox*Mail')).toBe(true)
  })

  it('rejects a many-wildcard pattern without backtracking', () => {
    expect(matchesChromiumPattern('a'.repeat(200), '*a*a*a*a*a*b')).toBe(false)
  })
})
