import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { publishDaemonEndpoint } from './daemon-endpoint-ownership'

describe('daemon endpoint ownership publication', () => {
  const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
  const directories: string[] = []

  beforeEach(() => {
    // Publication's ownership protocol is Unix-only; exercise it with regular files on every host.
    Object.defineProperty(process, 'platform', { value: 'linux', configurable: true })
  })

  afterEach(() => {
    if (originalPlatform) {
      Object.defineProperty(process, 'platform', originalPlatform)
    }
    for (const directory of directories.splice(0)) {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  function paths() {
    const directory = mkdtempSync(join(tmpdir(), 'orca-endpoint-ownership-'))
    directories.push(directory)
    return { bound: join(directory, '.pbound'), canonical: join(directory, 'sock'), directory }
  }

  it('replaces a proven-dead entry and removes the private bind', async () => {
    const { bound, canonical } = paths()
    writeFileSync(bound, 'new')
    writeFileSync(canonical, 'old-dead')
    const outcome = await publishDaemonEndpoint(bound, canonical, async () => 'refused')
    expect(outcome).toMatchObject({ status: 'published' })
    expect(readFileSync(canonical, 'utf8')).toBe('new')
    expect(existsSync(bound)).toBe(false)
  })

  it('leaves the entry untouched for an unknown probe outcome', async () => {
    const { bound, canonical } = paths()
    writeFileSync(bound, 'new')
    writeFileSync(canonical, 'maybe-live')
    const outcome = await publishDaemonEndpoint(bound, canonical, async () => 'unknown')
    expect(outcome).toEqual({ status: 'inconclusive' })
    expect(readFileSync(canonical, 'utf8')).toBe('maybe-live')
  })

  it('treats a throwing probe as inconclusive and preserves the entry', async () => {
    const { bound, canonical } = paths()
    writeFileSync(bound, 'new')
    writeFileSync(canonical, 'maybe-live')
    const outcome = await publishDaemonEndpoint(bound, canonical, async () => {
      throw new Error('probe timed out')
    })
    expect(outcome).toEqual({ status: 'inconclusive' })
    expect(readFileSync(canonical, 'utf8')).toBe('maybe-live')
  })

  it('does not replace an entry swapped during the first probe', async () => {
    const { bound, canonical, directory } = paths()
    writeFileSync(bound, 'new')
    writeFileSync(canonical, 'old-dead')
    let calls = 0
    const outcome = await publishDaemonEndpoint(bound, canonical, async () => {
      calls += 1
      if (calls > 1) {
        return 'connected'
      }
      const replacement = join(directory, 'replacement')
      writeFileSync(replacement, 'replacement-live')
      renameSync(replacement, canonical)
      return 'refused'
    })
    expect(outcome).toEqual({ status: 'occupied' })
    expect(readFileSync(canonical, 'utf8')).toBe('replacement-live')
  })

  it('stops when the second probe becomes live', async () => {
    const { bound, canonical } = paths()
    writeFileSync(bound, 'new')
    writeFileSync(canonical, 'old-dead-now-live')
    let calls = 0
    const outcome = await publishDaemonEndpoint(bound, canonical, async () => {
      calls += 1
      return calls === 1 ? 'refused' : 'connected'
    })
    expect(outcome).toEqual({ status: 'occupied' })
    expect(readFileSync(canonical, 'utf8')).toBe('old-dead-now-live')
  })

  it('does not overwrite an entry that keeps changing during publication', async () => {
    const { bound, canonical, directory } = paths()
    writeFileSync(bound, 'new')
    writeFileSync(canonical, 'old-dead')
    let calls = 0
    const outcome = await publishDaemonEndpoint(bound, canonical, async () => {
      calls += 1
      const replacement = join(directory, `replacement-${calls}`)
      writeFileSync(replacement, `replacement-${calls}`)
      renameSync(replacement, canonical)
      return 'refused'
    })
    expect(outcome).toEqual({ status: 'inconclusive' })
    expect(readFileSync(canonical, 'utf8')).toBe(`replacement-${calls}`)
  })
})
