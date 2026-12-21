import { mkdtempSync, rmSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { _resetSecretStoreForTests, setSecretStore } from '../../shared/secure-storage/secret-store'
import { createOrcadSecretStore } from '../orcad/credentials/orcad-secret-store'
import { readStoredCredentialToken } from './integration-credential-file'
import { openMacSafeStorageV10, rekeyLegacyOrcaCredential } from './legacy-orca-safe-storage'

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
    const store = createOrcadSecretStore()
    await store.prepare({
      keyDir: dir,
      platform: 'linux',
      env: {},
      legacyKeyring: null,
      machineIdentity: () => '0123456789abcdef0123456789abcdef'
    })
    setSecretStore(store)
  })

  afterEach(() => {
    _resetSecretStoreForTests()
    rmSync(dir, { recursive: true, force: true })
  })

  it('opens a Chromium v10 blob only with the key that sealed it', () => {
    expect(openMacSafeStorageV10(LEGACY_BLOB, LEGACY_KEY)).toBe(TOKEN)
    expect(openMacSafeStorageV10(LEGACY_BLOB, Buffer.alloc(16, 1))).toBeNull()
  })

  it('re-seals a token sealed under the old orca key so the current store reads it', async () => {
    const path = join(dir, 'notion-token.enc')
    await writeFile(path, LEGACY_BLOB)
    await expect(readStoredCredentialToken('Notion', LEGACY_BLOB)).rejects.toThrow()

    expect(await rekeyLegacyOrcaCredential('Notion', path, async () => LEGACY_KEY)).toBe(true)
    expect(await readStoredCredentialToken('Notion', await readFile(path))).toBe(TOKEN)
  })

  it('leaves the file untouched when the old key does not open it', async () => {
    const path = join(dir, 'notion-token.enc')
    await writeFile(path, LEGACY_BLOB)
    expect(await rekeyLegacyOrcaCredential('Notion', path, async () => Buffer.alloc(16, 1))).toBe(
      false
    )
    expect((await readFile(path)).equals(LEGACY_BLOB)).toBe(true)
  })
})
