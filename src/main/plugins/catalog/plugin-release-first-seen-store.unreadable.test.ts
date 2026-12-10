import { afterEach, describe, expect, it } from 'vitest'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PluginReleaseFirstSeenStore } from './plugin-release-first-seen-store'

describe('PluginReleaseFirstSeenStore unreadable preservation', () => {
  let dir: string

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('refuses to overwrite EACCES-locked records on every call', async () => {
    dir = mkdtempSync(join(tmpdir(), 'orca-first-seen-'))
    const file = join(dir, 'plugin-release-first-seen.json')
    writeFileSync(file, JSON.stringify({ 'plugin-x': { release: 'rel-1', firstSeenAt: 100 } }))
    chmodSync(file, 0o000)
    const store = new PluginReleaseFirstSeenStore(dir)
    await store.firstSeen('plugin-y', 'rel-2', 200)
    await store.firstSeen('plugin-z', 'rel-3', 300)
    chmodSync(file, 0o644)
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    expect(parsed['plugin-x']).toEqual({ release: 'rel-1', firstSeenAt: 100 })
    expect(parsed['plugin-y']).toBeUndefined()
    expect(parsed['plugin-z']).toBeUndefined()
  })

  it('reads the file again once it is readable and records a new release', async () => {
    dir = mkdtempSync(join(tmpdir(), 'orca-first-seen-'))
    const file = join(dir, 'plugin-release-first-seen.json')
    writeFileSync(file, JSON.stringify({ 'plugin-x': { release: 'rel-1', firstSeenAt: 100 } }))
    chmodSync(file, 0o000)
    const store = new PluginReleaseFirstSeenStore(dir)
    expect(await store.firstSeen('plugin-y', 'rel-2', 200)).toBe(200)
    chmodSync(file, 0o644)
    expect(await store.firstSeen('plugin-x', 'rel-1', 300)).toBe(100)
    expect(await store.firstSeen('plugin-y', 'rel-2', 400)).toBe(400)
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
      'plugin-x': { release: 'rel-1', firstSeenAt: 100 },
      'plugin-y': { release: 'rel-2', firstSeenAt: 400 }
    })
  })

  it('records a new plugin on a genuinely absent file (ENOENT)', async () => {
    dir = mkdtempSync(join(tmpdir(), 'orca-first-seen-'))
    const store = new PluginReleaseFirstSeenStore(dir)
    const firstSeenAt = await store.firstSeen('plugin-x', 'rel-1', 100)
    expect(firstSeenAt).toBe(100)
    expect(
      JSON.parse(readFileSync(join(dir, 'plugin-release-first-seen.json'), 'utf8'))['plugin-x']
    ).toEqual({ release: 'rel-1', firstSeenAt: 100 })
  })

  it('keeps the malformed-JSON reset branch: corrupt body still starts from defaults', async () => {
    dir = mkdtempSync(join(tmpdir(), 'orca-first-seen-'))
    const file = join(dir, 'plugin-release-first-seen.json')
    writeFileSync(file, '{ broken json')
    const store = new PluginReleaseFirstSeenStore(dir)
    await store.firstSeen('plugin-y', 'rel-2', 200)
    expect(JSON.parse(readFileSync(file, 'utf8'))['plugin-y']).toEqual({
      release: 'rel-2',
      firstSeenAt: 200
    })
  })
})
