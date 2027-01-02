import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { PLUGIN_PANEL_BRIDGE_SINCE } from '#shared/plugins/manifest/plugin-schema-field-docs'
import { PLUGIN_STORAGE_TOTAL_MAX_BYTES } from '#shared/plugins/workers/plugin-host-api-storage-schemas'
import { getSecretStore, setSecretStore } from '#shared/secure-storage/secret-store'
import type { ValidDiscoveredPlugin } from '../discovery/plugin-discovery'
import { testPluginManifest } from '../plugin-service.test-fixture'
import { UNSCOPED_PLUGIN_HOST_CALL } from '../workers/host-api/plugin-host-call-scope'
import { readPluginDeclaredSettings, writePluginDeclaredSetting } from './plugin-declared-settings'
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
  it.each([
    ['newer version', '{"version":2,"format":"next","entries":{"token":"sealed"}}'],
    [
      'invalid ciphertext number',
      '{"version":1,"format":"electron-safe-storage-v1","ciphertexts":{"token":42}}'
    ],
    [
      'invalid ciphertext null',
      '{"version":1,"format":"electron-safe-storage-v1","ciphertexts":{"token":null}}'
    ],
    [
      'invalid ciphertext object',
      '{"version":1,"format":"electron-safe-storage-v1","ciphertexts":{"token":{}}}'
    ]
  ])('leaves a vault with a %s in place', async (_kind, original) => {
    const root = await tempRoot()
    const vaultDir = join(root, 'acme.demo')
    const vaultPath = join(vaultDir, 'secrets.json.enc')
    await mkdir(vaultDir, { recursive: true })
    await writeFile(vaultPath, original)
    const store = new PluginSecretsStore(root, 'acme.demo', UNSCOPED_PLUGIN_HOST_CALL)

    expect(await store.set('token', 'replacement')).toMatchObject({ ok: false })
    expect(await store.get('token')).toMatchObject({ ok: false })
    await expect(store.delete('token')).rejects.toThrow('refusing to overwrite it')
    expect(await readdir(vaultDir)).toEqual(['secrets.json.enc'])
    expect(await readFile(vaultPath, 'utf8')).toBe(original)
  })

  it('keeps an emptied vault readable and writable after deleting the last secret', async () => {
    const root = await tempRoot()
    const vaultPath = join(root, 'acme.demo', 'secrets.json.enc')
    const store = new PluginSecretsStore(root, 'acme.demo', UNSCOPED_PLUGIN_HOST_CALL)

    expect(await store.set('token', 'only-secret')).toEqual({ ok: true, value: true })
    await store.delete('token')
    expect(JSON.parse(await readFile(vaultPath, 'utf8'))).toMatchObject({ ciphertexts: {} })
    expect(await store.get('token')).toEqual({ ok: true, value: null })
    expect(await store.set('next', 'replacement')).toEqual({ ok: true, value: true })
    expect(await store.get('next')).toEqual({ ok: true, value: 'replacement' })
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
    await expect(store.delete('token')).rejects.toThrow('refusing to overwrite it')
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
    expect(() => store.delete('token')).toThrow('refusing to overwrite it')
    expect(() => store.deleteWithPrefix('token')).toThrow('could not be read')
    expect((await readFile(storePath)).equals(original)).toBe(true)
  })

  it('refuses setting reset without notifying when settings.json is unreadable', async () => {
    const root = await tempRoot()
    const settingsDir = join(root, 'plugins-data', 'acme.demo')
    const settingsPath = join(settingsDir, 'settings.json')
    await mkdir(settingsDir, { recursive: true })
    await writeFile(settingsPath, '{')
    const plugin: ValidDiscoveredPlugin = {
      pluginKey: 'acme.demo',
      rootDir: join(root, 'plugins', 'acme.demo'),
      manifest: testPluginManifest({
        id: 'demo',
        publisher: 'acme',
        engines: { orca: `>=${PLUGIN_PANEL_BRIDGE_SINCE}` },
        capabilities: [{ kind: 'settings:own' }],
        contributes: {
          settings: [{ key: 'theme', title: 'Theme', type: 'string', default: 'light' }]
        }
      }),
      consentFingerprint: 'fp',
      contentHash: 'hash',
      isDev: false
    }
    const dataChanged = vi.fn()
    const host = {
      findValidPlugin: (key: string) => (key === 'acme.demo' ? plugin : null),
      userDataPath: root,
      dataChanged
    }

    expect(readPluginDeclaredSettings(host, 'acme.demo')?.values).toEqual({ theme: 'light' })
    expect(writePluginDeclaredSetting(host, 'acme.demo', 'theme', null)).toEqual({
      ok: false,
      error: 'storage file exists but could not be read; refusing to overwrite it'
    })
    expect(dataChanged).not.toHaveBeenCalled()
    expect(await readFile(settingsPath, 'utf8')).toBe('{')
  })
})

describe.each([
  ['storage.json', (root: string) => new PluginKvStore(root, 'acme.demo', 'storage.json')],
  [
    'secrets.json.enc',
    (root: string) => new PluginSecretsStore(root, 'acme.demo', UNSCOPED_PLUGIN_HOST_CALL)
  ]
] as const)('damaged %s', (fileName, openStore) => {
  it.each([
    ['empty file', ''],
    ['truncated JSON', '{"saved":42,'],
    ['array root', '[1,2]'],
    ['null root', 'null'],
    ['string root', '"saved"']
  ])('refuses to modify an existing %s', async (_kind, original) => {
    const root = await tempRoot()
    const storeDir = join(root, 'acme.demo')
    const storePath = join(storeDir, fileName)
    await mkdir(storeDir, { recursive: true })
    await writeFile(storePath, original)
    const store = openStore(root)

    expect(await store.set('token', 'replacement')).toMatchObject({
      ok: false,
      error: expect.stringContaining('refusing to overwrite it')
    })
    if (store instanceof PluginKvStore) {
      expect(() => store.delete('token')).toThrow('refusing to overwrite it')
      expect(() => store.deleteWithPrefix('token')).toThrow('refusing to overwrite it')
      expect(() => store.get('token')).toThrow('refusing to overwrite it')
      expect(() => store.keys()).toThrow('refusing to overwrite it')
      expect(store.getAll()).toEqual({})
    } else {
      await expect(store.delete('token')).rejects.toThrow('refusing to overwrite it')
      expect(await store.get('token')).toMatchObject({ ok: false })
    }
    expect(await readdir(storeDir)).toEqual([fileName])
    const bytes = await readFile(storePath)
    const expected = Buffer.from(original)
    expect(bytes).toHaveLength(expected.length)
    expect(bytes.equals(expected)).toBe(true)
  })

  it('refuses to modify when the store path is a directory', async () => {
    const root = await tempRoot()
    const storeDir = join(root, 'acme.demo')
    const storePath = join(storeDir, fileName)
    await mkdir(storePath, { recursive: true })
    const store = openStore(root)

    expect(await store.set('token', 'replacement')).toMatchObject({
      ok: false,
      error: expect.stringContaining('refusing to overwrite it')
    })
    if (store instanceof PluginKvStore) {
      expect(() => store.delete('token')).toThrow('refusing to overwrite it')
      expect(() => store.get('token')).toThrow('refusing to overwrite it')
    } else {
      await expect(store.delete('token')).rejects.toThrow('refusing to overwrite it')
      expect(await store.get('token')).toMatchObject({ ok: false })
    }
    expect(await readdir(storeDir)).toEqual([fileName])
  })

  it('resumes normal writes after restoring a readable store', async () => {
    const root = await tempRoot()
    const storePath = join(root, 'acme.demo', fileName)
    const store = openStore(root)
    expect((await store.set('kept', 'before')).ok).toBe(true)
    expect((await store.set('remove', 'also before')).ok).toBe(true)
    const snapshot = await readFile(storePath)

    await writeFile(storePath, '{')
    expect((await store.set('new', 'after')).ok).toBe(false)
    await writeFile(storePath, snapshot)

    expect((await store.set('new', 'after')).ok).toBe(true)
    await store.delete('remove')
    const restored = openStore(root)
    if (restored instanceof PluginKvStore) {
      expect(restored.get('kept')).toBe('before')
      expect(restored.get('new')).toBe('after')
      expect(restored.get('remove')).toBeUndefined()
    } else {
      expect(await restored.get('kept')).toEqual({ ok: true, value: 'before' })
      expect(await restored.get('new')).toEqual({ ok: true, value: 'after' })
      expect(await restored.get('remove')).toEqual({ ok: true, value: null })
    }
  })
})
