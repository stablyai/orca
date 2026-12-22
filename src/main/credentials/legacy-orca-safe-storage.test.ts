import { mkdtempSync, rmSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import type * as Os from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { _resetSecretStoreForTests, setSecretStore } from '../../shared/secure-storage/secret-store'
import { createOrcadSecretStore } from '../orcad/credentials/orcad-secret-store'
import { createEncryptedApiKeyFileStore } from './encrypted-api-key-file-store'
import { readStoredCredentialToken } from './integration-credential-file'
import {
  _setLegacyOrcaKeyForTests,
  decryptOrOpenLegacySync,
  openMacSafeStorageV10
} from './legacy-orca-safe-storage'
import { unsealProjectSecretString } from './project-secrets/project-secret-sealing'
import {
  API_KEY_ENVELOPE_PREFIX,
  getZcodePlanApiKeyPath,
  readZcodePlanApiKey
} from '../zcode/zcode-plan-api-key-store'
import { getSecretStore } from '../../shared/secure-storage/secret-store'
import { ProtectedSecretPersistence } from './protected-secret-persistence'

const home = vi.hoisted(() => ({ dir: '' }))
vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<typeof Os>()),
  homedir: () => home.dir
}))

// PBKDF2-SHA1("legacy-password", "saltysalt", 1003, 16) and `openssl enc -aes-128-cbc` with a 16-space IV.
const LEGACY_KEY = Buffer.from('92d46da76d08ab7b12b882177ef46d6c', 'hex')
const LEGACY_BLOB = Buffer.concat([
  Buffer.from('v10'),
  Buffer.from('09123456313c0e465fb654a6f18af6b0a5f5770f9d5f0fc305bab645ab6cfa5a', 'hex')
])
const TOKEN = 'ntn_test_token_123'

describe('legacy orca safeStorage re-key', () => {
  let dir: string

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'quibo-legacy-safe-storage-'))
    home.dir = dir
    const store = createOrcadSecretStore()
    await store.prepare({
      keyDir: dir,
      platform: 'linux',
      env: {},
      legacyKeyring: null,
      machineIdentity: () => '0123456789abcdef0123456789abcdef'
    })
    setSecretStore(store)
    _setLegacyOrcaKeyForTests(LEGACY_KEY)
  })

  afterEach(() => {
    _setLegacyOrcaKeyForTests(undefined)
    _resetSecretStoreForTests()
    rmSync(dir, { recursive: true, force: true })
  })

  it('opens a Chromium v10 blob only with the key that sealed it', () => {
    expect(openMacSafeStorageV10(LEGACY_BLOB, LEGACY_KEY)).toBe(TOKEN)
    expect(openMacSafeStorageV10(LEGACY_BLOB, Buffer.alloc(16, 1))).toBeNull()
  })

  it('integration credential files: reads and re-seals, and leaves the file when the old key does not fit', async () => {
    const path = join(dir, 'notion-token.enc')
    await writeFile(path, LEGACY_BLOB)
    _setLegacyOrcaKeyForTests(Buffer.alloc(16, 1))
    await expect(readStoredCredentialToken('Notion', LEGACY_BLOB, path)).rejects.toThrow()
    expect((await readFile(path)).equals(LEGACY_BLOB)).toBe(true)

    _setLegacyOrcaKeyForTests(LEGACY_KEY)
    expect(await readStoredCredentialToken('Notion', LEGACY_BLOB, path)).toBe(TOKEN)
    _setLegacyOrcaKeyForTests(null)
    expect(await readStoredCredentialToken('Notion', await readFile(path))).toBe(TOKEN)
  })

  it('API key envelope files: reads and re-seals under the current key', async () => {
    const prefix = 'orca-deepseek-api-key:v1:'
    const createStore = () =>
      createEncryptedApiKeyFileStore({
        fileName: 'deepseek-api-key.enc',
        envelopePrefix: prefix,
        providerLabel: 'DeepSeek',
        logScope: 'deepseek'
      })
    const { path } = createStore().envelopeFile()
    await mkdir(join(dir, '.orca'))
    await writeFile(path, `${prefix}encrypted:${LEGACY_BLOB.toString('base64')}`)

    expect(await createStore().read()).toBe(TOKEN)
    _setLegacyOrcaKeyForTests(null)
    expect(await createStore().read()).toBe(TOKEN)
  })

  it('protected profile secrets: unseal ahead and seal anew on the next save', async () => {
    const secrets = new ProtectedSecretPersistence()
    const ciphertext = LEGACY_BLOB.toString('base64')
    await secrets.unsealAhead([{ slot: 'settings.httpProxyUrl', ciphertext }])

    expect(secrets.decryptWithStatus('settings.httpProxyUrl', ciphertext)).toEqual({
      plaintext: TOKEN,
      status: 'decrypted'
    })
    const { blob } = secrets.encrypt('settings.httpProxyUrl', TOKEN)
    _setLegacyOrcaKeyForTests(null)
    expect(new ProtectedSecretPersistence().decrypt('settings.httpProxyUrl', blob)).toBe(TOKEN)
  })

  it('standalone envelope files: read and re-sealed in place', async () => {
    await mkdir(join(dir, '.orca'))
    const path = getZcodePlanApiKeyPath()
    await writeFile(path, `${API_KEY_ENVELOPE_PREFIX}encrypted:${LEGACY_BLOB.toString('base64')}`)

    expect(await readZcodePlanApiKey()).toBe(TOKEN)
    const resealed = (await readFile(path, 'utf8')).slice(API_KEY_ENVELOPE_PREFIX.length)
    expect(resealed.startsWith('encrypted:')).toBe(true)
    const payload = Buffer.from(resealed.slice('encrypted:'.length), 'base64')
    expect(getSecretStore().decryptString(payload)).toBe(TOKEN)
  })

  it('project secrets: unseal with the old key', async () => {
    expect(await unsealProjectSecretString(LEGACY_BLOB.toString('base64'))).toBe(TOKEN)
  })

  it('synchronous stores: open with the old key once it is read, and keep a keychain outage an error', () => {
    const fail = (): string => {
      throw new Error('bad decrypt')
    }
    expect(decryptOrOpenLegacySync(LEGACY_BLOB, fail)).toEqual({ plaintext: TOKEN, legacy: true })
    expect(() =>
      decryptOrOpenLegacySync(LEGACY_BLOB, () => {
        throw new Error('secrets_unavailable: locked')
      })
    ).toThrow('secrets_unavailable')
    _setLegacyOrcaKeyForTests(null)
    expect(() => decryptOrOpenLegacySync(LEGACY_BLOB, fail)).toThrow('bad decrypt')
  })
})
