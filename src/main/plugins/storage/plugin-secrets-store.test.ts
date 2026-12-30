import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const storageMocks = vi.hoisted(() => ({
  available: true,
  backend: 'gnome_libsecret',
  encryptString: vi.fn((value: string) => Buffer.from(`encrypted:${value}`, 'utf8')),
  decryptString: vi.fn((value: Buffer) => {
    const text = value.toString('utf8')
    if (!text.startsWith('encrypted:')) {
      throw new Error('wrong key or corrupt ciphertext')
    }
    return text.slice('encrypted:'.length)
  })
}))

vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => storageMocks.available,
    encryptString: storageMocks.encryptString,
    decryptString: storageMocks.decryptString,
    getSelectedStorageBackend: () => storageMocks.backend
  }
}))

import { PLUGIN_STORAGE_TOTAL_MAX_BYTES } from '../../../shared/plugins/workers/plugin-host-api-storage-schemas'
import { PluginSecretsStore } from './plugin-secrets-store'
import { PluginKvStore } from './plugin-storage-store'

const roots: string[] = []
const originalPlatform = process.platform

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'orca-plugin-secrets-'))
  roots.push(root)
  return root
}

beforeEach(() => {
  storageMocks.available = true
  storageMocks.backend = 'gnome_libsecret'
  storageMocks.encryptString.mockImplementation((value) =>
    Buffer.from(`encrypted:${value}`, 'utf8')
  )
  storageMocks.decryptString.mockImplementation((value) => {
    const text = value.toString('utf8')
    if (!text.startsWith('encrypted:')) {
      throw new Error('wrong key or corrupt ciphertext')
    }
    return text.slice('encrypted:'.length)
  })
})

afterEach(async () => {
  Object.defineProperty(process, 'platform', { value: originalPlatform })
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('PluginSecretsStore', () => {
  it('leaves a vault written by a newer Orca in place', async () => {
    const root = await tempRoot()
    const vaultDir = join(root, 'acme.demo')
    const vaultPath = join(vaultDir, 'secrets.json.enc')
    const original = '{"version":2,"format":"next","entries":{"token":"sealed"}}'
    await mkdir(vaultDir, { recursive: true })
    await writeFile(vaultPath, original)
    const store = new PluginSecretsStore(root, 'acme.demo')

    expect(store.set('token', 'replacement').ok).toBe(false)
    store.delete('token')
    expect(await readdir(vaultDir)).toEqual(['secrets.json.enc'])
    expect(await readFile(vaultPath, 'utf8')).toBe(original)
  })

  it('fails closed without OS encryption and writes no plaintext file', async () => {
    const root = await tempRoot()
    storageMocks.available = false
    const store = new PluginSecretsStore(root, 'acme.demo')

    expect(store.set('token', 'plaintext')).toMatchObject({ ok: false })
    expect(store.get('token')).toMatchObject({ ok: true, value: null })
    await expect(readFile(join(root, 'acme.demo', 'secrets.json.enc'))).rejects.toMatchObject({
      code: 'ENOENT'
    })
  })

  it('refuses to overwrite an oversized vault instead of treating it as empty', async () => {
    const root = await tempRoot()
    const vaultDir = join(root, 'acme.demo')
    const vaultPath = join(vaultDir, 'secrets.json.enc')
    await mkdir(vaultDir, { recursive: true })
    const original = Buffer.alloc(PLUGIN_STORAGE_TOTAL_MAX_BYTES + 1, 'x')
    await writeFile(vaultPath, original)
    const store = new PluginSecretsStore(root, 'acme.demo')

    expect(store.set('token', 'replacement')).toEqual({
      ok: false,
      error: 'secret vault exists but could not be read; refusing to overwrite it'
    })
    expect(store.get('token')).toEqual({
      ok: false,
      error: 'secret vault exists but could not be read; refusing to overwrite it'
    })
    expect((await readFile(vaultPath)).equals(original)).toBe(true)
  })
})

describe('PluginKvStore', () => {
  it('refuses to overwrite an oversized store instead of treating it as empty', async () => {
    const root = await tempRoot()
    const storeDir = join(root, 'acme.demo')
    const storePath = join(storeDir, 'storage.json')
    await mkdir(storeDir, { recursive: true })
    const original = Buffer.alloc(PLUGIN_STORAGE_TOTAL_MAX_BYTES + 1, 'x')
    await writeFile(storePath, original)
    const store = new PluginKvStore(root, 'acme.demo', 'storage.json')

    expect(store.set('token', 'replacement')).toEqual({
      ok: false,
      error: 'storage file exists but could not be read; refusing to overwrite it'
    })
    store.delete('token')
    expect(() => store.deleteWithPrefix('token')).toThrow('could not be read')
    expect((await readFile(storePath)).equals(original)).toBe(true)
  })
})

describe.each([
  ['storage.json', (root: string) => new PluginKvStore(root, 'acme.demo', 'storage.json')],
  ['secrets.json.enc', (root: string) => new PluginSecretsStore(root, 'acme.demo')]
] as const)('damaged %s', (fileName, openStore) => {
  it.each(['{"saved":42,', '[1,2]', 'null', '"saved"'])(
    'keeps %s aside before saving over it',
    async (original) => {
      const root = await tempRoot()
      const storeDir = join(root, 'acme.demo')
      const storePath = join(storeDir, fileName)
      await mkdir(storeDir, { recursive: true })
      await writeFile(storePath, original)
      const store = openStore(root)

      store.delete('token')
      expect(await readFile(storePath, 'utf8')).toBe(original)

      expect(store.set('token', 'replacement').ok).toBe(true)
      expect(store.set('other', 'second').ok).toBe(true)
      const aside = (await readdir(storeDir)).filter((name) => name !== fileName)
      expect(aside).toEqual([expect.stringMatching(/\.corrupt-\d+$/)])
      expect(await readFile(join(storeDir, aside[0]), 'utf8')).toBe(original)
      expect(openStore(root).get('token')).toEqual(
        fileName === 'storage.json' ? 'replacement' : { ok: true, value: 'replacement' }
      )
    }
  )
})
