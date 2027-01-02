import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import type * as Os from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  _resetSecretStoreForTests,
  getSecretStore,
  setSecretStore
} from '../../shared/secure-storage/secret-store'

const homeState = vi.hoisted(() => ({ dir: '' }))

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof Os>()
  return {
    ...actual,
    homedir: () => homeState.dir
  }
})

const fsFailure = vi.hoisted((): { readFile?: Error; rename?: Error } => ({}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return {
    ...actual,
    readFile: (...args: Parameters<typeof actual.readFile>) =>
      fsFailure.readFile ? Promise.reject(fsFailure.readFile) : actual.readFile(...args),
    rename: (...args: Parameters<typeof actual.rename>) =>
      fsFailure.rename ? Promise.reject(fsFailure.rename) : actual.rename(...args)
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
    vi.useRealTimers()
    _resetSecretStoreForTests()
    vi.restoreAllMocks()
    delete fsFailure.readFile
    delete fsFailure.rename
    rmSync(homeState.dir, { recursive: true, force: true })
  })

  it('refuses a blank-key provider edit without erasing the saved key when the key store is locked', async () => {
    const {
      openAiCompatibleSpeechProviderEnvelopeFile,
      readOpenAiCompatibleSpeechProvider,
      saveOpenAiCompatibleSpeechProvider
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

    const edit = { ...provider, model: 'two', apiKey: '' }
    const available = vi.spyOn(baseStore, 'isEncryptionAvailable').mockReturnValue(false)
    await expect(saveVerifiedOpenAiCompatibleSpeechProvider(edit)).rejects.toThrow(
      'key store is unavailable'
    )
    expect(readFileSync(filePath, 'utf8')).toBe(sealedBefore)

    available.mockReturnValue(true)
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

describe('a saved dictation provider key', () => {
  const PREFIX = 'orca-openai-compatible-speech:v1:'
  const saved = { baseUrl: 'https://one.example/v1', model: 'one', apiKey: 'made-up-key' }
  const blankEdit = { ...saved, model: 'two', apiKey: '' }
  const sealed = (value: unknown): string =>
    `${PREFIX}encrypted:${Buffer.from(`sealed:${JSON.stringify(value)}`).toString('base64')}`

  async function setup() {
    const { openAiCompatibleSpeechProviderEnvelopeFile, ...store } =
      await import('../speech/openai-compatible-speech-provider-store')
    const { saveVerifiedOpenAiCompatibleSpeechProvider: save } =
      await import('../speech/openai-api-key-verification')
    const sessionFetch = await import('../network/main-session-fetch')
    const verify = vi
      .spyOn(sessionFetch, 'cloudSessionFetch')
      .mockImplementation(async () => new Response(null, { status: 400 }))
    await store.saveOpenAiCompatibleSpeechProvider(saved)
    const path = openAiCompatibleSpeechProviderEnvelopeFile().path
    return {
      save,
      verify,
      path,
      onDisk: () => readFileSync(path, 'utf8'),
      clear: store.clearOpenAiCompatibleSpeechProvider,
      read: store.readOpenAiCompatibleSpeechProvider
    }
  }

  beforeEach(() => {
    homeState.dir = mkdtempSync(join(tmpdir(), 'orca-key-store-'))
    setSecretStore({
      isEncryptionAvailable: () => true,
      encryptString: (plaintext) => Buffer.from(`sealed:${plaintext}`, 'utf8'),
      decryptString: (ciphertext) => {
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
    _resetSecretStoreForTests()
    vi.restoreAllMocks()
    delete fsFailure.readFile
    delete fsFailure.rename
    rmSync(homeState.dir, { recursive: true, force: true })
  })

  it.each([
    [
      'access refused',
      () =>
        void vi.spyOn(getSecretStore(), 'decryptString').mockImplementation(() => {
          throw new Error('denied')
        })
    ],
    [
      'locked in backend mode',
      () =>
        setSecretStore({
          ...getSecretStore(),
          isEncryptionAvailable: () => false,
          refreshStatus: async () => ({ encryptionAvailable: false, electronSyncAvailable: false })
        })
    ],
    [
      'locked after the status check',
      () =>
        setSecretStore({
          ...getSecretStore(),
          refreshStatus: async () => ({ encryptionAvailable: true, electronSyncAvailable: true }),
          decryptStringAsync: async () => {
            throw new Error('secrets_unavailable: locked')
          }
        })
    ],
    [
      'sealed by another Windows user',
      (path: string) =>
        writeFileSync(path, `${PREFIX}encrypted:${Buffer.from('other-user').toString('base64')}`)
    ],
    ['damaged', (path: string) => writeFileSync(path, 'not an envelope')],
    [
      'half written',
      (path: string) => writeFileSync(path, readFileSync(path, 'utf8').slice(0, 80))
    ],
    ['empty', (path: string) => writeFileSync(path, '')],
    [
      'held by another program',
      () => {
        fsFailure.readFile = Object.assign(new Error('busy'), { code: 'EBUSY' })
      }
    ]
  ])('survives a blank-key save when it cannot be read: %s', async (_name, breakKey) => {
    const { save, path, onDisk } = await setup()
    breakKey(path)
    const before = onDisk()
    await expect(save(blankEdit)).rejects.toThrow(/could not be (decrypted|read)/)
    expect(onDisk()).toBe(before)
  })

  it('never goes to another address, and a second blank save keeps it', async () => {
    const { save, verify, onDisk } = await setup()
    await save(blankEdit)
    await save(blankEdit)
    expect(onDisk()).toBe(sealed({ ...blankEdit, apiKey: 'made-up-key' }))

    verify.mockClear()
    await save({ ...blankEdit, baseUrl: 'https://two.example/v1' })
    expect(verify).toHaveBeenCalledTimes(1)
    expect(verify.mock.calls[0]?.[0]).toBe('https://two.example/v1/audio/transcriptions')
    expect(new Headers(verify.mock.calls[0]?.[1]?.headers).has('authorization')).toBe(false)
    expect(onDisk()).toBe(sealed({ ...blankEdit, baseUrl: 'https://two.example/v1' }))
  })

  it('refuses a blank edit when the key is already in memory and the key store locks', async () => {
    const { save, verify, read, onDisk } = await setup()
    expect(await read()).toEqual(saved)
    const before = onDisk()
    const available = vi.spyOn(getSecretStore(), 'isEncryptionAvailable').mockReturnValue(false)
    expect(await read()).toEqual(saved)

    await expect(save(blankEdit)).rejects.toThrow('key store is unavailable')
    expect(verify).not.toHaveBeenCalled()
    expect(onDisk()).toBe(before)
    expect(await read()).toEqual(saved)

    available.mockReturnValue(true)
    await save(blankEdit)
    expect(await read()).toEqual({ ...blankEdit, apiKey: 'made-up-key' })
  })

  it.each([
    [
      'normal mode',
      (lock: () => void) => {
        const available = vi.spyOn(getSecretStore(), 'isEncryptionAvailable')
        return {
          lock: () => {
            available.mockReturnValue(false)
            lock()
          },
          unlock: () => {
            available.mockReturnValue(true)
          }
        }
      }
    ],
    [
      'backend mode',
      (lock: () => void) => {
        let ready = true
        setSecretStore({
          ...getSecretStore(),
          isEncryptionAvailable: () => ready,
          refreshStatus: async () => ({ encryptionAvailable: ready, electronSyncAvailable: ready })
        })
        return {
          lock: () => {
            ready = false
            lock()
          },
          unlock: () => {
            ready = true
          }
        }
      }
    ]
  ])(
    'refuses to write a kept sealed key in plaintext when the key store locks during verification (%s)',
    async (_mode, makeLock) => {
      const { save, verify, onDisk } = await setup()
      const before = onDisk()
      let lockedDuringVerify = false
      const controls = makeLock(() => {
        lockedDuringVerify = true
      })
      verify.mockImplementationOnce(async () => {
        controls.lock()
        return new Response(null, { status: 400 })
      })

      await expect(save(blankEdit)).rejects.toThrow('key store is unavailable')
      expect(lockedDuringVerify).toBe(true)
      expect(onDisk()).toBe(before)

      controls.unlock()
      await save(blankEdit)
      expect(onDisk()).toBe(sealed({ ...blankEdit, apiKey: 'made-up-key' }))
    }
  )

  it.each([
    ['missing address', { model: 'one', apiKey: 'made-up-key' }],
    ['null address', { baseUrl: null, model: 'one', apiKey: 'made-up-key' }],
    ['wrong address', { baseUrl: 'not-a-url', model: 'one', apiKey: 'made-up-key' }],
    ['wrong model type', { baseUrl: saved.baseUrl, model: 123, apiKey: 'made-up-key' }],
    ['wrong key type', { baseUrl: saved.baseUrl, model: 'one', apiKey: 123 }]
  ])(
    'refuses a blank edit on an invalid saved record (%s), while typing a key or removing works',
    async (_kind, malformed) => {
      const { save, verify, path, onDisk, clear, read } = await setup()
      const badEnvelope = sealed(malformed)
      writeFileSync(path, badEnvelope)

      await expect(save(blankEdit)).rejects.toThrow(/could not be decrypted/)
      expect(verify).not.toHaveBeenCalled()
      expect(onDisk()).toBe(badEnvelope)

      const repaired = { ...saved, model: 'two', apiKey: 'replacement-key' }
      await save(repaired)
      expect(onDisk()).toBe(sealed(repaired))

      writeFileSync(path, badEnvelope)
      await clear()
      expect(await read()).toBeNull()
    }
  )

  it('survives a save that stops before the new file is in place', async () => {
    const { save, path, onDisk } = await setup()
    writeFileSync(`${path}.1.tmp`, PREFIX)
    const before = onDisk()
    fsFailure.rename = Object.assign(new Error('stopped'), { code: 'EIO' })
    await expect(save({ ...saved, apiKey: 'newer-key' })).rejects.toThrow('stopped')
    expect(onDisk()).toBe(before)
    expect(
      readdirSync(homeState.dir, { recursive: true }).filter((name) =>
        String(name).includes('.tmp')
      )
    ).toHaveLength(1)
  })

  it('keeps the v1.4.330 file format in both directions', async () => {
    const { save, onDisk, path } = await setup()
    // Bytes written by v1.4.330 with this stand-in key store.
    const old =
      'orca-openai-compatible-speech:v1:encrypted:c2VhbGVkOnsiYmFzZVVybCI6Imh0dHBzOi8vb25lLmV4YW1wbGUvdjEiLCJtb2RlbCI6Im9uZSIsImFwaUtleSI6Im1hZGUtdXAta2V5In0='
    expect(onDisk()).toBe(old)
    writeFileSync(path, old)
    await save({ ...saved, apiKey: '' })
    expect(onDisk()).toBe(old)
  })

  it('stays readable without a key store and is sealed once there is one', async () => {
    const { save, onDisk } = await setup()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const available = vi.spyOn(getSecretStore(), 'isEncryptionAvailable').mockReturnValue(false)
    await save(saved)
    await save(blankEdit)
    const kept = { ...blankEdit, apiKey: 'made-up-key' }
    expect(onDisk()).toBe(
      `${PREFIX}plaintext:${Buffer.from(JSON.stringify(kept)).toString('base64')}`
    )
    available.mockReturnValue(true)
    await save(blankEdit)
    expect(onDisk()).toBe(sealed(kept))
  })

  it('of a usage provider opens after an unlock that follows startup', async () => {
    const { saveMiniMaxSessionCookie } = await import('../minimax/minimax-cookie-store')
    const { saveZcodePlanApiKey } = await import('../zcode/zcode-plan-api-key-store')
    await saveMiniMaxSessionCookie('_token=made-up')
    await saveZcodePlanApiKey('made-up-plan-key')
    // A fresh copy of each store holds no key in memory, like a restart.
    vi.resetModules()
    let available = false
    setSecretStore({
      ...getSecretStore(),
      isEncryptionAvailable: () => available,
      refreshStatus: async () => {
        available = true
        return { encryptionAvailable: true, electronSyncAvailable: true }
      }
    })
    const minimax = await import('../minimax/minimax-cookie-store')
    expect(await minimax.readMiniMaxSessionCookie()).toBe('_token=made-up')
    available = false
    const zcode = await import('../zcode/zcode-plan-api-key-store')
    expect(await zcode.readZcodePlanApiKey()).toBe('made-up-plan-key')
  })
})
