import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
})
