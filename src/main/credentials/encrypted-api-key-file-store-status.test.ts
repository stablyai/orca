import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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
const readState = vi.hoisted(() => ({
  keyReads: 0,
  afterRead: null as null | (() => void),
  failReadsWithEacces: false
}))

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
