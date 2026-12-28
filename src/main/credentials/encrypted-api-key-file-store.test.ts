import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type * as Os from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { _resetSecretStoreForTests, setSecretStore } from '../../shared/secure-storage/secret-store'
import { savedCredentialUnreadableAsync } from './saved-credential-readability'

const homeState = vi.hoisted(() => ({ dir: '' }))

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof Os>()
  return {
    ...actual,
    homedir: () => homeState.dir
  }
})

import { createEncryptedApiKeyFileStore } from './encrypted-api-key-file-store'
import { createEncryptedApiKeyFileStoreAsync } from './encrypted-api-key-file-store-async'

function createStoreInstance() {
  return createEncryptedApiKeyFileStore({
    fileName: 'deepseek-api-key.enc',
    envelopePrefix: 'orca-deepseek-api-key:v1:',
    providerLabel: 'DeepSeek',
    logScope: 'deepseek'
  })
}

describe('createEncryptedApiKeyFileStore cross-process invalidation', () => {
  let decryptCalls = 0

  beforeEach(() => {
    homeState.dir = mkdtempSync(join(tmpdir(), 'orca-key-store-'))
    decryptCalls = 0
    setSecretStore({
      isEncryptionAvailable: () => true,
      encryptString: (plaintext) => Buffer.from(`sealed:${plaintext}`, 'utf8'),
      decryptString: (ciphertext) => {
        decryptCalls += 1
        const text = ciphertext.toString('utf8')
        if (!text.startsWith('sealed:')) {
          throw new Error('foreign ciphertext')
        }
        return text.slice('sealed:'.length)
      },
      describeProtectionGap: () => null
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    _resetSecretStoreForTests()
    vi.restoreAllMocks()
    rmSync(homeState.dir, { recursive: true, force: true })
  })

  it('invalidates cached plaintext on cross-process forget, rotation, and foreign reseal while caching unchanged reads', async () => {
    const processA = createStoreInstance()
    const processB = createStoreInstance()

    await processB.save('sk-initial-001')
    expect(await processA.read()).toBe('sk-initial-001')
    expect(decryptCalls).toBe(1)

    // Unchanged disk file hits the stat-validated cache without re-decrypting.
    expect(await processA.read()).toBe('sk-initial-001')
    expect(decryptCalls).toBe(1)

    // Cross-process Forget: Process B deletes the shared file; Process A returns null immediately.
    await processB.clear()
    expect(await processA.read()).toBeNull()

    // Cross-process Rotation: Process A caches key-1, Process B rotates to key-2 (same length).
    await processB.save('sk-rotated-001')
    expect(await processA.read()).toBe('sk-rotated-001')
    const decryptsAfterFirstRotationRead = decryptCalls
    expect(await processA.read()).toBe('sk-rotated-001')
    expect(decryptCalls).toBe(decryptsAfterFirstRotationRead)

    await processB.save('sk-rotated-002')
    expect(await processA.read()).toBe('sk-rotated-002')
    expect(decryptCalls).toBe(decryptsAfterFirstRotationRead + 1)

    // Cross-process Forget + Re-save with same-length key.
    await processB.clear()
    await processB.save('sk-rotated-003')
    expect(await processA.read()).toBe('sk-rotated-003')

    // Cross-process replacement with foreign ciphertext must reject rather than returning the old cached key.
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    writeFileSync(
      processA.envelopeFile().path,
      `orca-deepseek-api-key:v1:encrypted:${Buffer.from('other-app-seal', 'utf8').toString('base64')}`,
      'utf8'
    )
    await expect(processA.read()).rejects.toThrow('DeepSeek API key could not be decrypted')
    await expect(processA.read()).rejects.toThrow('DeepSeek API key could not be decrypted')
    errorSpy.mockRestore()
  })

  it('uses async secret-store methods for Ollama credential save, read, and readability checks', async () => {
    const encryptStringAsync = vi.fn(async (plaintext: string) =>
      Buffer.from(`sealed:${plaintext}`, 'utf8')
    )
    const decryptStringAsync = vi.fn(async (ciphertext: Buffer) => {
      const text = ciphertext.toString('utf8')
      if (!text.startsWith('sealed:')) {
        throw new Error('foreign ciphertext')
      }
      return text.slice('sealed:'.length)
    })
    setSecretStore({
      isEncryptionAvailable: () => true,
      encryptString: () => {
        throw new Error('sync encryption is unavailable')
      },
      encryptStringAsync,
      decryptString: () => {
        throw new Error('sync decryption is unavailable')
      },
      decryptStringAsync,
      describeProtectionGap: () => null
    })

    const store = createEncryptedApiKeyFileStoreAsync({
      fileName: 'ollama-cloud-api-key.enc',
      envelopePrefix: 'orca-ollama-cloud-api-key:v1:',
      providerLabel: 'Ollama cloud',
      logScope: 'ollama-cloud',
      singleLine: true
    })
    await store.save('ollama-key')
    expect(await store.read()).toBe('ollama-key')
    expect(
      await savedCredentialUnreadableAsync({
        path: store.envelopeFile().path,
        envelopePrefix: 'orca-ollama-cloud-api-key:v1:'
      })
    ).toBeUndefined()
    expect(encryptStringAsync).toHaveBeenCalled()
    expect(decryptStringAsync).toHaveBeenCalled()
  })
})
