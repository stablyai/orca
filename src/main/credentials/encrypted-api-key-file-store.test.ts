import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof Os>()
  return {
    ...actual,
    homedir: () => homeState.dir
  }
})

import { createEncryptedApiKeyFileStore } from './encrypted-api-key-file-store'
import { lock as acquireFileLock } from '../../shared/filesystem/file-lock'
import * as httpClient from '../network/http-client'
import { startDeepSeekUsageFetch } from '../rate-limits/service/service-deepseek-usage-fetch'
import type { ProviderRateLimits } from '../../shared/agent-usage/rate-limits/rate-limit-types'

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
    _resetRequireOsBackedCredentialProtectionForTests()
    _resetSecretStoreForTests()
    vi.restoreAllMocks()
    rmSync(homeState.dir, { recursive: true, force: true })
  })

  it('invalidates cached plaintext on cross-process forget, rotation, and foreign reseal while caching unchanged reads', async () => {
    const processA = createStoreInstance()
    const processB = createStoreInstance()

    await processB.save('fixture-key-initial-001')
    expect(await processA.read()).toBe('fixture-key-initial-001')
    expect(decryptCalls).toBe(1)

    // Unchanged disk file hits the stat-validated cache without re-decrypting.
    expect(await processA.read()).toBe('fixture-key-initial-001')
    expect(decryptCalls).toBe(1)

    // Cross-process Forget: Process B deletes the shared file; Process A returns null immediately.
    await processB.clear()
    expect(await processA.read()).toBeNull()

    // Cross-process Rotation: Process A caches key-1, Process B rotates to key-2 (same length).
    await processB.save('fixture-key-rotated-001')
    expect(await processA.read()).toBe('fixture-key-rotated-001')
    const decryptsAfterFirstRotationRead = decryptCalls
    expect(await processA.read()).toBe('fixture-key-rotated-001')
    expect(decryptCalls).toBe(decryptsAfterFirstRotationRead)

    await processB.save('fixture-key-rotated-002')
    expect(await processA.read()).toBe('fixture-key-rotated-002')
    expect(decryptCalls).toBe(decryptsAfterFirstRotationRead + 1)

    // Cross-process Forget + Re-save with same-length key.
    await processB.clear()
    await processB.save('fixture-key-rotated-003')
    expect(await processA.read()).toBe('fixture-key-rotated-003')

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

  it('stops sending forgotten bearer and uses rotated bearer in DeepSeek usage polling, even during Retry-After', async () => {
    const fixedNowMs = 1_796_300_000_000
    const retryAfterUntilMs = fixedNowMs + 60_000
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(fixedNowMs)
    const processA = createStoreInstance()
    const processB = createStoreInstance()
    const sentAuthHeaders: string[] = []

    const mockFetch = vi.fn<typeof fetch>(async (_input, init) => {
      const headers = new Headers(init?.headers)
      sentAuthHeaders.push(headers.get('authorization') ?? '')
      return new Response(
        JSON.stringify({
          is_available: true,
          balance_infos: [
            {
              currency: 'USD',
              total_balance: '5.00',
              granted_balance: '0.00',
              topped_up_balance: '5.00'
            }
          ]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    })
    vi.spyOn(httpClient, 'getMainHttpClient').mockReturnValue({
      fetch: mockFetch,
      proxySession: () => null
    })

    let lastHash = ''
    let generation = 0
    const pollState: { current: ProviderRateLimits | null } = { current: null }

    const runPoll = async (rateLimitedUntilMs?: number) => {
      const task = startDeepSeekUsageFetch({
        signal: new AbortController().signal,
        enabled: true,
        rateLimitedUntilMs,
        previous: pollState.current,
        resolveConfig: async () => {
          const apiKey = await processA.read()
          return {
            config: { apiKey: apiKey ?? '', source: apiKey ? 'saved' : null },
            error: null
          }
        },
        getGeneration: () => generation,
        getLastConfigHash: () => lastHash,
        onConfigChanged: (nextHash) => {
          lastHash = nextHash
          generation += 1
        },
        withFetchingStatus: (prev) =>
          prev ?? {
            provider: 'deepseek',
            session: null,
            weekly: null,
            updatedAt: 0,
            error: null,
            status: 'fetching'
          },
        onBeforeFetch: (next) => {
          pollState.current = next
        },
        getCurrent: () => pollState.current
      })
      const result = await task.promise
      if (result.settled.status === 'fulfilled' && !result.skipped) {
        pollState.current = result.settled.value
      }
      return result
    }

    // Initial poll in Process A caches fixture-key-old-001 and fetches balance.
    await processA.save('fixture-key-old-001')
    const first = await runPoll()
    expect(first.skipped).toBe(false)
    expect(sentAuthHeaders).toEqual(['Bearer fixture-key-old-001'])
    expect(pollState.current?.status).toBe('ok')

    // Process B forgets the key while Process A has a future Retry-After hold.
    await processB.clear()
    const afterForget = await runPoll(retryAfterUntilMs)
    expect(afterForget.configChanged).toBe(true)
    expect(afterForget.skipped).toBe(false)
    expect(sentAuthHeaders).toEqual(['Bearer fixture-key-old-001'])
    expect(pollState.current?.status).toBe('unavailable')
    expect(pollState.current?.prepaidBalance).toBeNull()

    // Process B saves a rotated key; Process A polls with the new bearer immediately.
    await processB.save('fixture-key-new-002')
    const afterRotate = await runPoll(retryAfterUntilMs)
    expect(afterRotate.configChanged).toBe(true)
    expect(afterRotate.skipped).toBe(false)
    expect(sentAuthHeaders).toEqual(['Bearer fixture-key-old-001', 'Bearer fixture-key-new-002'])
    expect(pollState.current?.status).toBe('ok')

    // Unchanged key under active Retry-After hold still skips network fetch.
    const held = await runPoll(retryAfterUntilMs)
    expect(held.skipped).toBe(true)
    expect(sentAuthHeaders).toEqual(['Bearer fixture-key-old-001', 'Bearer fixture-key-new-002'])
  })

  it('refuses to save plaintext when OS-backed protection is required but unavailable, leaving the existing key intact', async () => {
    const store = createStoreInstance()
    await store.save('fixture-key-existing-001')
    const before = readFileSync(store.envelopeFile().path, 'utf8')

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    setSecretStore({
      isEncryptionAvailable: () => false,
      encryptString: () => {
        throw new Error('unavailable')
      },
      decryptString: () => {
        throw new Error('unavailable')
      },
      describeProtectionGap: () => 'no OS keyring',
      describeSealing: () => ({ kind: 'none', reason: 'no OS keyring' })
    })
    setRequireOsBackedCredentialProtectionResolver(() => true)

    await expect(store.save('fixture-key-replacement-002')).rejects.toThrow(
      'OS-backed protection is required'
    )
    expect(readFileSync(store.envelopeFile().path, 'utf8')).toBe(before)
    expect(warnSpy).not.toHaveBeenCalled()
    warnSpy.mockRestore()
  })

  it('saves sealed keys when required OS-keychain protection is available and keeps the plaintext fallback when not required', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const store = createStoreInstance()
    setSecretStore({
      isEncryptionAvailable: () => true,
      encryptString: (plaintext) => Buffer.from(`sealed:${plaintext}`, 'utf8'),
      decryptString: (ciphertext) => ciphertext.toString('utf8').slice('sealed:'.length),
      describeProtectionGap: () => null,
      describeSealing: () => ({ kind: 'os-keychain' })
    })
    setRequireOsBackedCredentialProtectionResolver(() => true)
    await store.save('fixture-key-sealed-001')
    expect(await store.protection()).toBe('sealed')
    expect(await store.read()).toBe('fixture-key-sealed-001')

    await store.clear()
    setSecretStore({
      isEncryptionAvailable: () => false,
      encryptString: () => Buffer.from('unused', 'utf8'),
      decryptString: () => {
        throw new Error('unavailable')
      },
      describeProtectionGap: () => 'no OS keyring',
      describeSealing: () => ({ kind: 'none', reason: 'no OS keyring' })
    })
    setRequireOsBackedCredentialProtectionResolver(() => false)
    await store.save('fixture-key-plain-001')
    expect(await store.protection()).toBe('plaintext')
    warnSpy.mockRestore()
  })

  it('refuses host-key and unknown sealing when OS-backed protection is required', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const store = createStoreInstance()
    const sealedStore = {
      isEncryptionAvailable: () => true,
      encryptString: (plaintext: string) => Buffer.from(`sealed:${plaintext}`, 'utf8'),
      decryptString: (ciphertext: Buffer) => ciphertext.toString('utf8').slice('sealed:'.length),
      describeProtectionGap: () => null
    }
    setRequireOsBackedCredentialProtectionResolver(() => true)

    setSecretStore({
      ...sealedStore,
      describeSealing: () => ({ kind: 'host-key' as const, warning: 'host-held key' })
    })
    await expect(store.save('fixture-key-hostkey-001')).rejects.toThrow('host-key')
    expect(await store.protection()).toBeNull()

    setSecretStore({ ...sealedStore })
    await expect(store.save('fixture-key-unknown-001')).rejects.toThrow(
      'does not report OS-keychain sealing'
    )
    expect(await store.protection()).toBeNull()
    warnSpy.mockRestore()
  })

  it('writes the legacy encrypted kind under the requirement so pre-PR readers keep working', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const store = createStoreInstance()
    const sealedStore = {
      isEncryptionAvailable: () => true,
      encryptString: (plaintext: string) => Buffer.from(`sealed:${plaintext}`, 'utf8'),
      decryptString: (ciphertext: Buffer) => ciphertext.toString('utf8').slice('sealed:'.length),
      describeProtectionGap: () => null
    }

    // Saved under a real OS keychain with the requirement on: legacy kind, save-time provenance.
    setSecretStore({ ...sealedStore, describeSealing: () => ({ kind: 'os-keychain' as const }) })
    setRequireOsBackedCredentialProtectionResolver(() => true)
    await store.save('fixture-key-ossealed-001')
    expect(await store.osSealed()).toBe(true)
    expect(await store.protection()).toBe('sealed')
    expect(await store.status()).toEqual({
      configured: true,
      protection: 'sealed',
      osSealed: true,
      currentBackendOsSealed: true
    })
    expect(readFileSync(store.envelopeFile().path, 'utf8')).toContain(':encrypted:')

    // The keyring later disappears: saved provenance stays OS-sealed; only the separately
    // reported current-backend readiness flips.
    setSecretStore({
      ...sealedStore,
      isEncryptionAvailable: () => false,
      describeSealing: () => ({ kind: 'none' as const, reason: 'keyring locked' })
    })
    expect(await store.osSealed()).toBe(true)
    expect(await store.status()).toEqual({
      configured: true,
      protection: 'sealed',
      osSealed: true,
      currentBackendOsSealed: false
    })

    // The same trusted backend with the requirement off also uses the legacy kind, and its
    // save-time sealing really was the OS keychain, so provenance still records os-sealed.
    setRequireOsBackedCredentialProtectionResolver(() => false)
    setSecretStore({ ...sealedStore, describeSealing: () => ({ kind: 'os-keychain' as const }) })
    await store.save('fixture-key-generic-002')
    expect(await store.osSealed()).toBe(true)
    expect(readFileSync(store.envelopeFile().path, 'utf8')).toContain(':encrypted:')

    // Saved under host-key sealing with the requirement off: generic ciphertext, never OS-sealed.
    setSecretStore({
      ...sealedStore,
      describeSealing: () => ({ kind: 'host-key' as const, warning: 'host-held key' })
    })
    await store.save('fixture-key-hostkey-002')
    expect(await store.osSealed()).toBe(false)
    expect(await store.protection()).toBe('sealed')
    expect(await store.read()).toBe('fixture-key-hostkey-002')

    // Saved in the basic_text era (sealing available, requirement off): generic provenance.
    // A later trusted backend must not relabel that unchanged file OS-sealed.
    setSecretStore({
      ...sealedStore,
      describeSealing: () => ({ kind: 'none' as const, reason: 'the keyring uses basic_text.' })
    })
    await store.save('fixture-key-basictext-003')
    setSecretStore({ ...sealedStore, describeSealing: () => ({ kind: 'os-keychain' as const }) })
    expect(await store.osSealed()).toBe(false)
    expect(await store.status()).toMatchObject({ osSealed: false, currentBackendOsSealed: true })
    expect(await store.read()).toBe('fixture-key-basictext-003')

    // A legacy generic encrypted envelope with no recorded provenance reports unknown saved
    // protection even under a trusted backend now; only current readiness is separate.
    writeFileSync(
      store.envelopeFile().path,
      `orca-deepseek-api-key:v1:encrypted:${Buffer.from('sealed:fixture-key-legacy-001', 'utf8').toString('base64')}`,
      'utf8'
    )
    expect(await store.osSealed()).toBe(false)
    expect(await store.status()).toMatchObject({ osSealed: false, currentBackendOsSealed: true })
    expect(await store.read()).toBe('fixture-key-legacy-001')
    warnSpy.mockRestore()
  })

  it('keeps policy-on saves readable under pre-PR reader rules', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const store = createStoreInstance()
    const sealedStore = {
      isEncryptionAvailable: () => true,
      encryptString: (plaintext: string) => Buffer.from(`sealed:${plaintext}`, 'utf8'),
      decryptString: (ciphertext: Buffer) => ciphertext.toString('utf8').slice('sealed:'.length),
      describeProtectionGap: () => null
    }
    setSecretStore({ ...sealedStore, describeSealing: () => ({ kind: 'os-keychain' as const }) })
    setRequireOsBackedCredentialProtectionResolver(() => true)
    await store.save('fixture-key-compat-001')

    // Pre-PR decoder: only encrypted/plaintext kinds, payload decrypted with the same store.
    const raw = readFileSync(store.envelopeFile().path, 'utf8')
    const { envelopePrefix } = store.envelopeFile()
    const rest = raw.slice(envelopePrefix.length)
    const separator = rest.indexOf(':')
    const kind = rest.slice(0, separator)
    expect(kind === 'encrypted' || kind === 'plaintext').toBe(true)
    const payload = Buffer.from(rest.slice(separator + 1), 'base64')
    expect(sealedStore.decryptString(payload)).toBe('fixture-key-compat-001')

    // The legacy kind also keeps the pre-PR overwrite guard meaningful: encrypted envelopes
    // this host cannot decrypt classify sealed-elsewhere (covered by the readability suites).
    warnSpy.mockRestore()
  })

  it('waits for another process’s save before clearing', async () => {
    const store = createStoreInstance()
    await store.save('fixture-key-locked-001')
    const { path } = store.envelopeFile()
    const release = await acquireFileLock(path)
    let cleared = false
    const clearing = store.clear().then(() => {
      cleared = true
    })
    // ast-grep-ignore: test-no-real-time-wait -- proving a held lock blocks needs real time to pass
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(cleared).toBe(false)
    expect(existsSync(path)).toBe(true)
    await release()
    await clearing
    expect(existsSync(path)).toBe(false)
  })
})
