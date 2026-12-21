import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import type * as Os from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  _resetRequireOsBackedCredentialProtectionForTests,
  setRequireOsBackedCredentialProtectionResolver
} from '../../shared/secure-storage/credential-protection-requirement'
import { _resetSecretStoreForTests, setSecretStore } from '../../shared/secure-storage/secret-store'

const homeState = vi.hoisted(() => ({ dir: '' }))
const readState = vi.hoisted(
  (): { keyReads: number; afterRead: null | (() => void); failReadsWithEacces: boolean } => ({
    keyReads: 0,
    afterRead: null,
    failReadsWithEacces: false
  })
)

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof Os>()
  return { ...actual, homedir: () => homeState.dir }
})

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return {
    ...actual,
    readFile: async (...args: Parameters<typeof actual.readFile>) => {
      if (readState.failReadsWithEacces && String(args[0]).endsWith('deepseek-api-key.enc')) {
        throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' })
      }
      const result = await actual.readFile(...args)
      if (String(args[0]).endsWith('deepseek-api-key.enc')) {
        readState.keyReads += 1
        readState.afterRead?.()
      }
      return result
    }
  }
})

import { ApiKeyFileUnreadableError } from './api-key-file-unreadable-error'
import { createEncryptedApiKeyFileStore } from './encrypted-api-key-file-store'
import { lock as acquireFileLock } from '../../shared/filesystem/file-lock'

function createStoreInstance() {
  return createEncryptedApiKeyFileStore({
    fileName: 'deepseek-api-key.enc',
    envelopePrefix: 'orca-deepseek-api-key:v1:',
    providerLabel: 'DeepSeek',
    logScope: 'deepseek'
  })
}

describe('encrypted API key status single-read snapshot', () => {
  beforeEach(() => {
    homeState.dir = mkdtempSync(join(tmpdir(), 'orca-key-status-'))
    readState.keyReads = 0
    readState.afterRead = null
    readState.failReadsWithEacces = false
    setSecretStore({
      isEncryptionAvailable: () => true,
      encryptString: (plaintext) => Buffer.from(`sealed:${plaintext}`, 'utf8'),
      decryptString: (cipher) => cipher.toString('utf8').slice('sealed:'.length),
      describeProtectionGap: () => null,
      describeSealing: () => ({ kind: 'os-keychain' })
    })
    setRequireOsBackedCredentialProtectionResolver(() => true)
  })

  afterEach(() => {
    _resetRequireOsBackedCredentialProtectionForTests()
    _resetSecretStoreForTests()
    vi.restoreAllMocks()
    rmSync(homeState.dir, { recursive: true, force: true })
  })

  it('derives every status field from one read even when another process clears the file mid-status', async () => {
    const store = createStoreInstance()
    await store.save('fixture-key-snapshot-001')
    const path = store.envelopeFile().path

    readState.keyReads = 0
    readState.afterRead = () => {
      // A second process sharing ~/.orca clears the key after our read captured its bytes.
      rmSync(path, { force: true })
    }
    await expect(store.status()).resolves.toEqual({
      configured: true,
      protection: 'sealed',
      osSealed: true,
      currentBackendOsSealed: true
    })
    expect(readState.keyReads).toBe(1)
  })

  it('keeps the snapshot when another process replaces the key with plaintext mid-status', async () => {
    const store = createStoreInstance()
    await store.save('fixture-key-snapshot-002')
    const path = store.envelopeFile().path

    readState.keyReads = 0
    readState.afterRead = () => {
      writeFileSync(
        path,
        `orca-deepseek-api-key:v1:plaintext:${Buffer.from('replaced-key', 'utf8').toString('base64')}`,
        'utf8'
      )
    }
    await expect(store.status()).resolves.toEqual({
      configured: true,
      protection: 'sealed',
      osSealed: true,
      currentBackendOsSealed: true
    })
    expect(readState.keyReads).toBe(1)
  })

  it('rejects status on an indeterminate read instead of reporting a saved key', async () => {
    const store = createStoreInstance()
    await store.save('fixture-key-unreadable-001')
    readState.failReadsWithEacces = true
    await expect(store.status()).rejects.toBeInstanceOf(ApiKeyFileUnreadableError)
  })

  it('keeps unknown protection for a successfully-read file with unrecognized provenance', async () => {
    const store = createStoreInstance()
    mkdirSync(join(homeState.dir, '.orca'), { recursive: true })
    writeFileSync(store.envelopeFile().path, 'unrecognized-bytes', 'utf8')
    await expect(store.status()).resolves.toEqual({
      configured: true,
      protection: null,
      osSealed: false,
      currentBackendOsSealed: true
    })
  })

  it('does not bind saved provenance to an envelope another process replaced mid-save', async () => {
    const store = createStoreInstance()
    await store.save('fixture-key-first-001')
    const path = store.envelopeFile().path
    const successor = `orca-deepseek-api-key:v1:encrypted:${Buffer.from('sealed:fixture-key-other-001', 'utf8').toString('base64')}`
    // The first envelope read during the next save is the provenance pre-check: a
    // concurrent writer replaces the envelope right after it, before the sidecar lands.
    readState.afterRead = () => {
      readState.afterRead = null
      writeFileSync(path, successor, 'utf8')
    }
    await store.save('fixture-key-second-001')
    expect(readFileSync(path, 'utf8')).toBe(successor)
    // The surviving envelope never recorded OS-sealed provenance, so status must not
    // claim the first save's provenance for it.
    await expect(store.status()).resolves.toEqual({
      configured: true,
      protection: 'sealed',
      osSealed: false,
      currentBackendOsSealed: true
    })
  })

  it('holds the envelope write behind the cross-process lock until the holder releases it', async () => {
    const store = createStoreInstance()
    await store.save('fixture-key-before-lock-001')
    const path = store.envelopeFile().path
    const before = readFileSync(path, 'utf8')
    const release = await acquireFileLock(path)
    let settled = false
    const saving = store.save('fixture-key-during-lock-001').then(() => {
      settled = true
    })
    // Give the save every chance to (incorrectly) stage while the lock is held.
    // ast-grep-ignore: test-no-real-time-wait -- proving the save stays blocked needs a window; no condition settles while correctly blocked
    await new Promise((resolve) => setTimeout(resolve, 150))
    expect(settled).toBe(false)
    expect(readFileSync(path, 'utf8')).toBe(before)
    await release()
    await saving
    expect(settled).toBe(true)
    await expect(store.read()).resolves.toBe('fixture-key-during-lock-001')
    expect((await store.status()).osSealed).toBe(true)
  })

  it('hardens an owned mode-000 file before reading status instead of reporting unavailable', async () => {
    if (process.platform === 'win32') {
      return
    }
    const store = createStoreInstance()
    await store.save('fixture-key-mode000-001')
    const path = store.envelopeFile().path
    chmodSync(path, 0o000)
    try {
      await expect(store.status()).resolves.toEqual({
        configured: true,
        protection: 'sealed',
        osSealed: true,
        currentBackendOsSealed: true
      })
      expect(statSync(path).mode & 0o777).toBe(0o600)
    } finally {
      chmodSync(path, 0o600)
    }
  })

  it('hardens the credential directory before acquiring the save lock', async () => {
    if (process.platform === 'win32') {
      return
    }
    const store = createStoreInstance()
    await store.save('fixture-key-before-dirlock-001')
    const dir = join(homeState.dir, '.orca')
    chmodSync(dir, 0o500)
    try {
      await store.save('fixture-key-after-dirlock-001')
      expect(statSync(dir).mode & 0o777).toBe(0o700)
      await expect(store.read()).resolves.toBe('fixture-key-after-dirlock-001')
    } finally {
      chmodSync(dir, 0o700)
    }
  })

  it('reports an absent key from the single failed read', async () => {
    const store = createStoreInstance()
    readState.keyReads = 0
    await expect(store.status()).resolves.toEqual({
      configured: false,
      protection: null,
      osSealed: false,
      currentBackendOsSealed: true
    })
    expect(readState.keyReads).toBe(0)
  })
})
