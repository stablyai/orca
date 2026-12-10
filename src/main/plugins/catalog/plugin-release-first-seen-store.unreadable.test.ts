// Draft fails-on-main test for B-030 (plugin-release-first-seen-store.ts).
// Baseline expectation: case 1 fails (locked records get overwritten, including the cached second call).
// Patched expectation: all cases pass.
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

  it('refuses to overwrite EACCES-locked records, including the cached second call', async () => {
    dir = mkdtempSync(join(tmpdir(), 'orca-b030-'))
    const file = join(dir, 'plugin-release-first-seen.json')
    writeFileSync(file, JSON.stringify({ 'plugin-x': { release: 'rel-1', firstSeenAt: 100 } }))
    chmodSync(file, 0o000)
    const store = new PluginReleaseFirstSeenStore(dir)
    await store.firstSeen('plugin-y', 'rel-2', 200)
    // Second call hits the cached empty record: the write veto must still cover this path.
    await store.firstSeen('plugin-z', 'rel-3', 300)
    chmodSync(file, 0o644)
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    expect(parsed['plugin-x']).toEqual({ release: 'rel-1', firstSeenAt: 100 })
    expect(parsed['plugin-y']).toBeUndefined()
    expect(parsed['plugin-z']).toBeUndefined()
  })

  it('records a new plugin on a genuinely absent file (ENOENT)', async () => {
    dir = mkdtempSync(join(tmpdir(), 'orca-b030-'))
    const store = new PluginReleaseFirstSeenStore(dir)
    const firstSeenAt = await store.firstSeen('plugin-x', 'rel-1', 100)
    expect(firstSeenAt).toBe(100)
    expect(
      JSON.parse(readFileSync(join(dir, 'plugin-release-first-seen.json'), 'utf8'))['plugin-x']
    ).toEqual({ release: 'rel-1', firstSeenAt: 100 })
  })

  it('keeps the malformed-JSON reset branch: corrupt body still starts from defaults', async () => {
    dir = mkdtempSync(join(tmpdir(), 'orca-b030-'))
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
