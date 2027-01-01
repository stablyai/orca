import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { PLUGIN_STORAGE_TOTAL_MAX_BYTES } from '#shared/plugins/workers/plugin-host-api-storage-schemas'
import { getSecretStore, setSecretStore } from '#shared/secure-storage/secret-store'
import { UNSCOPED_PLUGIN_HOST_CALL } from '../workers/host-api/plugin-host-call-scope'
import { PluginSecretsStore } from './plugin-secrets-store'
import { PluginKvStore } from './plugin-storage-store'

const roots: string[] = []

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'orca-plugin-secrets-'))
  roots.push(root)
  return root
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

beforeEach(() => {
  setSecretStore({ ...getSecretStore(), describeSealing: () => ({ kind: 'os-keychain' }) })
})

describe('PluginSecretsStore', () => {
  it('leaves a vault written by a newer Orca in place', async () => {
    const root = await tempRoot()
    const vaultDir = join(root, 'acme.demo')
    const vaultPath = join(vaultDir, 'secrets.json.enc')
    const original = '{"version":2,"format":"next","entries":{"token":"sealed"}}'
    await mkdir(vaultDir, { recursive: true })
    await writeFile(vaultPath, original)
    const store = new PluginSecretsStore(root, 'acme.demo', UNSCOPED_PLUGIN_HOST_CALL)

    expect((await store.set('token', 'replacement')).ok).toBe(false)
    await store.delete('token')
    expect(await readdir(vaultDir)).toEqual(['secrets.json.enc'])
    expect(await readFile(vaultPath, 'utf8')).toBe(original)
  })

  it('fails closed without OS encryption and writes no plaintext file', async () => {
    const root = await tempRoot()
    setSecretStore({ ...getSecretStore(), isEncryptionAvailable: () => false })
    const store = new PluginSecretsStore(root, 'acme.demo', UNSCOPED_PLUGIN_HOST_CALL)

    expect(await store.set('token', 'plaintext')).toMatchObject({ ok: false })
    expect(await store.get('token')).toMatchObject({ ok: true, value: null })
    await expect(readFile(join(root, 'acme.demo', 'secrets.json.enc'))).rejects.toMatchObject({
      code: 'ENOENT'
    })
  })

  it('keeps both secrets when separate calls save to the same vault concurrently', async () => {
    const root = await tempRoot()
    const local = getSecretStore()
    setSecretStore({
      ...local,
      encryptStringAsync: async (value) => local.encryptString(value),
      decryptStringAsync: async (cipher) => local.decryptString(cipher)
    })
    const vault = () => new PluginSecretsStore(root, 'acme.demo', UNSCOPED_PLUGIN_HOST_CALL)
    await Promise.all([vault().set('first', 'one'), vault().set('second', 'two')])
    expect(await vault().get('first')).toEqual({ ok: true, value: 'one' })
    expect(await vault().get('second')).toEqual({ ok: true, value: 'two' })
  })

  it('refuses to overwrite an oversized vault instead of treating it as empty', async () => {
    const root = await tempRoot()
    const vaultDir = join(root, 'acme.demo')
    const vaultPath = join(vaultDir, 'secrets.json.enc')
    await mkdir(vaultDir, { recursive: true })
    const original = Buffer.alloc(PLUGIN_STORAGE_TOTAL_MAX_BYTES + 1, 'x')
    await writeFile(vaultPath, original)
    const store = new PluginSecretsStore(root, 'acme.demo', UNSCOPED_PLUGIN_HOST_CALL)

    expect(await store.set('token', 'replacement')).toEqual({
      ok: false,
      error: 'secret vault exists but could not be read; refusing to overwrite it'
    })
    expect(await store.get('token')).toEqual({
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
  [
    'secrets.json.enc',
    (root: string) => new PluginSecretsStore(root, 'acme.demo', UNSCOPED_PLUGIN_HOST_CALL)
  ]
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

      await store.delete('token')
      expect(await readFile(storePath, 'utf8')).toBe(original)

      expect((await store.set('token', 'replacement')).ok).toBe(true)
      expect((await store.set('other', 'second')).ok).toBe(true)
      const aside = (await readdir(storeDir)).filter((name) => name !== fileName)
      expect(aside).toEqual([expect.stringMatching(/\.corrupt-\d+$/)])
      expect(await readFile(join(storeDir, aside[0]), 'utf8')).toBe(original)
      expect(await openStore(root).get('token')).toEqual(
        fileName === 'storage.json' ? 'replacement' : { ok: true, value: 'replacement' }
      )
    }
  )
})
