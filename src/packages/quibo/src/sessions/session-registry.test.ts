import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openSessionRegistry, sessionRegistryPath } from './session-registry'

let userData: string
let filePath: string

beforeEach(() => {
  userData = mkdtempSync(join(tmpdir(), 'quibo-registry-'))
  filePath = sessionRegistryPath(userData)
})

afterEach(() => {
  rmSync(userData, { recursive: true, force: true })
})

describe('session registry persistence', () => {
  it('keeps entries across reopen, including a half-written temporary file', () => {
    let at = 100
    const first = openSessionRegistry(filePath, { now: () => at })
    first.set('architect', 'wt@@1111aaaa')
    at = 200
    first.set('Q-071', 'wt@@2222bbbb')
    at = 300
    first.set('architect', 'wt@@1111aaaa')
    first.set('__proto__', 'wt@@3333cccc')
    writeFileSync(`${filePath}.999.tmp`, '{"version":1,"entr')

    expect(openSessionRegistry(filePath).list()).toEqual([
      { name: 'architect', sessionId: 'wt@@1111aaaa', registeredAt: 100, updatedAt: 300 },
      { name: 'Q-071', sessionId: 'wt@@2222bbbb', registeredAt: 200, updatedAt: 200 },
      { name: '__proto__', sessionId: 'wt@@3333cccc', registeredAt: 300, updatedAt: 300 }
    ])
  })

  it('sets a corrupt file aside and keeps working', () => {
    const registry = openSessionRegistry(filePath, { now: () => 5 })
    registry.set('architect', 'wt@@1111aaaa')
    writeFileSync(filePath, '{"version":1,"entr')

    expect(registry.list()).toEqual([])
    expect(readFileSync(`${filePath}.corrupt-5`, 'utf8')).toBe('{"version":1,"entr')
    registry.set('Q-071', 'wt@@2222bbbb')
    expect(registry.get('Q-071')?.sessionId).toBe('wt@@2222bbbb')
  })

  it('never overwrites a file written by a newer version', () => {
    openSessionRegistry(filePath).set('architect', 'wt@@1111aaaa')
    const newer = '{"version":2,"sessions":{}}'
    writeFileSync(filePath, newer)

    expect(() => openSessionRegistry(filePath).set('Q-071', 'x')).toThrow('newer version')
    expect(readFileSync(filePath, 'utf8')).toBe(newer)
    expect(readdirSync(dirname(filePath))).toEqual(['session-registry.json'])
  })

  it('replaces the file instead of rewriting it in place', () => {
    const registry = openSessionRegistry(filePath, { now: () => 1 })
    registry.set('architect', 'wt@@1111aaaa')
    // A second name for the old file: an in-place write would change it too.
    const previous = join(userData, 'previous.json')
    linkSync(filePath, previous)
    const before = readFileSync(previous, 'utf8')

    registry.set('Q-071', 'wt@@2222bbbb')
    expect(readFileSync(previous, 'utf8')).toBe(before)
    registry.remove('architect')
    expect(readFileSync(previous, 'utf8')).toBe(before)
    expect(readdirSync(dirname(filePath))).toEqual(['session-registry.json'])
  })

  it.each([
    ['an empty file', ''],
    ['an entry without a session', '{"version":1,"entries":[{"name":"architect"}]}'],
    ['JSON without a version', '{"entries":[]}']
  ])('recovers from %s without losing the bytes', (_label, damaged) => {
    mkdirSync(dirname(filePath), { recursive: true })
    writeFileSync(filePath, damaged)
    const registry = openSessionRegistry(filePath, { now: () => 7 })

    registry.set('architect', 'wt@@1111aaaa')

    expect(readFileSync(`${filePath}.corrupt-7`, 'utf8')).toBe(damaged)
    expect(openSessionRegistry(filePath).list()).toEqual([
      { name: 'architect', sessionId: 'wt@@1111aaaa', registeredAt: 7, updatedAt: 7 }
    ])
  })

  it('treats an unreadable file as an error, not as an empty registry', () => {
    mkdirSync(filePath, { recursive: true })

    expect(() => openSessionRegistry(filePath).set('architect', 'wt@@1111aaaa')).toThrow()
    expect(readdirSync(dirname(filePath))).toEqual(['session-registry.json'])
  })
})

describe('session registry attach states', () => {
  it('keeps one entry per name through reattach, replacement and repeated removal', () => {
    let at = 0
    const attach = (sessionId: string, time: number) => {
      at = time
      // Reopened each time, as after an app restart.
      openSessionRegistry(filePath, { now: () => at }).set('Q-077', sessionId)
      return openSessionRegistry(filePath).list()
    }

    expect(attach('wt@@1111aaaa', 10)).toEqual([
      { name: 'Q-077', sessionId: 'wt@@1111aaaa', registeredAt: 10, updatedAt: 10 }
    ])
    expect(attach('wt@@1111aaaa', 20)).toEqual([
      { name: 'Q-077', sessionId: 'wt@@1111aaaa', registeredAt: 10, updatedAt: 20 }
    ])
    expect(attach('wt@@2222bbbb', 30)).toEqual([
      { name: 'Q-077', sessionId: 'wt@@2222bbbb', registeredAt: 30, updatedAt: 30 }
    ])

    const registry = openSessionRegistry(filePath)
    expect(registry.remove('Q-077')).toBe(true)
    expect(registry.remove('Q-077')).toBe(false)
    expect(openSessionRegistry(filePath).list()).toEqual([])
  })

  it('does not create a file when removing from a registry that never existed', () => {
    expect(openSessionRegistry(filePath).remove('Q-077')).toBe(false)
    expect(existsSync(filePath)).toBe(false)
  })
})
