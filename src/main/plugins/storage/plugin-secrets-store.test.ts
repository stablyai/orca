import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { getSecretStore, setSecretStore } from '#shared/secure-storage/secret-store'
import { PLUGIN_STORAGE_TOTAL_MAX_BYTES } from '../../../shared/plugins/workers/plugin-host-api-storage-schemas'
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

describe('PluginSecretsStore', () => {
  beforeEach(() => {
    setSecretStore({ ...getSecretStore(), describeSealing: () => ({ kind: 'os-keychain' }) })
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
    expect((await readFile(storePath)).equals(original)).toBe(true)
  })
})
