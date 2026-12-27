import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { PluginKvStore } from './plugin-storage-store'

describe('PluginKvStore.get', () => {
  const dirs: string[] = []

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('does not leak Object.prototype properties for unset keys', () => {
    const root = mkdtempSync(join(tmpdir(), 'plugin-kv-store-'))
    dirs.push(root)
    const store = new PluginKvStore(root, 'acme.demo', 'storage.json')

    expect(store.get('toString')).toBeUndefined()
    expect(store.get('constructor')).toBeUndefined()
    expect(store.get('hasOwnProperty')).toBeUndefined()

    expect(store.set('theme', 'dark')).toEqual({ ok: true })
    expect(store.get('theme')).toBe('dark')
  })
})
