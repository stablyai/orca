import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import type * as Os from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  _resetRequireOsBackedCredentialProtectionForTests,
  setRequireOsBackedCredentialProtectionResolver
} from '../../shared/secure-storage/credential-protection-requirement'
import {
  _resetSecretStoreForTests,
  setSecretStore,
  type SecretSealing
} from '../../shared/secure-storage/secret-store'

const homeState = vi.hoisted(() => ({ dir: '' }))

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof Os>()
  return { ...actual, homedir: () => homeState.dir }
})

import {
  clearZcodePlanApiKey,
  getZcodePlanApiKeyPath,
  getZcodePlanApiKeyProtection,
  saveZcodePlanApiKey
} from './zcode-plan-api-key-store'

function installStore(available: boolean, sealing: SecretSealing): void {
  setSecretStore({
    isEncryptionAvailable: () => available,
    encryptString: (plaintext) => Buffer.from(`sealed:${plaintext}`, 'utf8'),
    decryptString: (ciphertext) => ciphertext.toString('utf8').slice('sealed:'.length),
    describeProtectionGap: () => (available ? null : 'no OS keyring'),
    describeSealing: () => sealing
  })
}

describe('saveZcodePlanApiKey OS-backed requirement', () => {
  beforeEach(() => {
    homeState.dir = mkdtempSync(join(tmpdir(), 'orca-zcode-key-'))
  })

  afterEach(async () => {
    _resetRequireOsBackedCredentialProtectionForTests()
    _resetSecretStoreForTests()
    vi.restoreAllMocks()
    await clearZcodePlanApiKey().catch(() => {})
    rmSync(homeState.dir, { recursive: true, force: true })
  })

  it('saves sealed when required and OS-keychain sealing is active', async () => {
    installStore(true, { kind: 'os-keychain' })
    setRequireOsBackedCredentialProtectionResolver(() => true)
    await saveZcodePlanApiKey('glm-sealed-001')
    expect(await getZcodePlanApiKeyProtection()).toBe('sealed')
  })

  it('refuses before writing when required but the backend is unavailable, host-key, or basic_text', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    setRequireOsBackedCredentialProtectionResolver(() => true)
    const keyPath = getZcodePlanApiKeyPath()

    installStore(false, { kind: 'none', reason: 'no OS keyring' })
    await expect(saveZcodePlanApiKey('glm-new-001')).rejects.toThrow(
      'OS-backed protection is required'
    )
    expect(existsSync(keyPath)).toBe(false)

    installStore(true, { kind: 'host-key', warning: 'host-held key' })
    await expect(saveZcodePlanApiKey('glm-new-001')).rejects.toThrow('host-key')
    expect(existsSync(keyPath)).toBe(false)

    installStore(true, { kind: 'none', reason: 'obfuscated with a built-in key' })
    await expect(saveZcodePlanApiKey('glm-new-001')).rejects.toThrow('built-in key')
    expect(existsSync(keyPath)).toBe(false)
    warnSpy.mockRestore()
  })

  it('leaves an existing key intact on refusal and keeps plaintext fallback when not required', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    installStore(true, { kind: 'os-keychain' })
    await saveZcodePlanApiKey('glm-existing-001')
    const before = readFileSync(getZcodePlanApiKeyPath(), 'utf8')

    installStore(false, { kind: 'none', reason: 'no OS keyring' })
    setRequireOsBackedCredentialProtectionResolver(() => true)
    await expect(saveZcodePlanApiKey('glm-replacement-002')).rejects.toThrow(
      'OS-backed protection is required'
    )
    expect(readFileSync(getZcodePlanApiKeyPath(), 'utf8')).toBe(before)

    setRequireOsBackedCredentialProtectionResolver(() => false)
    await saveZcodePlanApiKey('glm-plain-001')
    expect(await getZcodePlanApiKeyProtection()).toBe('plaintext')
    warnSpy.mockRestore()
  })
})
