import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import type * as Os from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setDesktopCoreOwnerForProcess } from '#shared/backend/desktop-core-owner-switch'
import {
  _resetSecretStoreForTests,
  getSecretStore,
  setSecretStore
} from '../../shared/secure-storage/secret-store'
import { isSecretUnavailableError } from './protected-secret-async-cache'

const homeState = vi.hoisted(() => ({ dir: '' }))

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof Os>()
  return {
    ...actual,
    homedir: () => homeState.dir
  }
})

import { createEncryptedApiKeyFileStore } from './encrypted-api-key-file-store'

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
    setDesktopCoreOwnerForProcess(null)
    vi.useRealTimers()
    _resetSecretStoreForTests()
    vi.restoreAllMocks()
    rmSync(homeState.dir, { recursive: true, force: true })
  })

  it('refuses a blank-key provider edit without erasing the saved key when the backend key store is locked', async () => {
    setDesktopCoreOwnerForProcess('backend')
    const {
      openAiCompatibleSpeechProviderEnvelopeFile,
      readOpenAiCompatibleSpeechProvider,
      saveOpenAiCompatibleSpeechProvider,
      summarizeOpenAiCompatibleSpeechProvider
    } = await import('../speech/openai-compatible-speech-provider-store')
    const { saveVerifiedOpenAiCompatibleSpeechProvider } =
      await import('../speech/openai-api-key-verification')
    const sessionFetch = await import('../network/main-session-fetch')
    vi.spyOn(sessionFetch, 'cloudSessionFetch').mockResolvedValue(
      new Response(null, { status: 400 })
    )

    const baseStore = getSecretStore()
    const provider = { baseUrl: 'http://127.0.0.1:1/v1', model: 'one', apiKey: 'saved-secret-key' }
    await saveOpenAiCompatibleSpeechProvider(provider)
    const filePath = openAiCompatibleSpeechProviderEnvelopeFile().path
    const sealedBefore = readFileSync(filePath, 'utf8')

    // Case 1: status reports unlocked, then unseal fails with secrets_unavailable:.
    setSecretStore({
      ...baseStore,
      isEncryptionAvailable: () => true,
      refreshStatus: async () => ({ encryptionAvailable: true, electronSyncAvailable: true }),
      encryptStringAsync: async (plaintext) => baseStore.encryptString(plaintext),
      decryptStringAsync: async () => {
        throw new Error('secrets_unavailable: encryption is unavailable')
      }
    })
    const edit = { baseUrl: provider.baseUrl, model: 'two', apiKey: '' }
    const saveErr = await saveVerifiedOpenAiCompatibleSpeechProvider(edit).catch(
      (error: unknown) => error
    )
    expect(readFileSync(filePath, 'utf8')).toBe(sealedBefore)
    expect(isSecretUnavailableError(saveErr)).toBe(true)
    const readErr = await summarizeOpenAiCompatibleSpeechProvider().catch((e: unknown) => e)
    expect(isSecretUnavailableError(readErr)).toBe(true)

    // Case 2: the key store locks after the provider is already cached.
    setSecretStore(baseStore)
    expect(await readOpenAiCompatibleSpeechProvider()).toEqual(provider)
    setSecretStore({
      ...baseStore,
      isEncryptionAvailable: () => false,
      refreshStatus: async () => ({ encryptionAvailable: false, electronSyncAvailable: false }),
      encryptStringAsync: async () => {
        throw new Error('secrets_unavailable: encryption is unavailable')
      },
      decryptStringAsync: async () => {
        throw new Error('secrets_unavailable: encryption is unavailable')
      }
    })
    const lockedSaveErr = await saveVerifiedOpenAiCompatibleSpeechProvider(edit).catch(
      (e: unknown) => e
    )
    expect(isSecretUnavailableError(lockedSaveErr)).toBe(true)
    expect(readFileSync(filePath, 'utf8')).toBe(sealedBefore)
    const lockedReadErr = await summarizeOpenAiCompatibleSpeechProvider().catch((e: unknown) => e)
    expect(isSecretUnavailableError(lockedReadErr)).toBe(true)

    // Availability can return before unseal succeeds. The old cached key cannot hide the failure.
    setSecretStore({
      ...getSecretStore(),
      isEncryptionAvailable: () => true,
      refreshStatus: async () => ({ encryptionAvailable: true, electronSyncAvailable: true })
    })
    const retryErr = await summarizeOpenAiCompatibleSpeechProvider().catch((e: unknown) => e)
    expect(isSecretUnavailableError(retryErr)).toBe(true)

    // Once unlocked, the original key is still intact on disk.
    setSecretStore({
      ...baseStore,
      isEncryptionAvailable: () => true,
      refreshStatus: async () => ({ encryptionAvailable: true, electronSyncAvailable: true }),
      encryptStringAsync: async (plaintext) => baseStore.encryptString(plaintext),
      decryptStringAsync: async (cipher) => baseStore.decryptString(cipher)
    })
    expect(await readOpenAiCompatibleSpeechProvider()).toEqual(provider)
  })

  it('keeps a provider key on a blank edit when the keychain unlocks after startup', async () => {
    const { saveOpenAiCompatibleSpeechProvider, resolveOpenAiCompatibleSpeechProviderInput } =
      await import('../speech/openai-compatible-speech-provider-store')
    const provider = { baseUrl: 'https://example.org/v1', model: 'one', apiKey: 'fixture' }
    await saveOpenAiCompatibleSpeechProvider(provider)
    let available = false
    setSecretStore({
      ...getSecretStore(),
      isEncryptionAvailable: () => available,
      refreshStatus: async () => {
        available = true
        return { encryptionAvailable: true, electronSyncAvailable: true }
      }
    })
    const edit = { ...provider, model: 'two', apiKey: '' }
    expect((await resolveOpenAiCompatibleSpeechProviderInput(edit)).apiKey).toBe('fixture')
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
})
