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
  clearOpenAiSpeechApiKey,
  getOpenAiKeyPath,
  getOpenAiSpeechApiKeyProtection,
  saveOpenAiSpeechApiKey
} from './openai-api-key-store'

function installStore(available: boolean, sealing: SecretSealing): void {
  setSecretStore({
    isEncryptionAvailable: () => available,
    // Binary prefix keeps the fake ciphertext classifiable as sealed, like real safeStorage output.
    encryptString: (plaintext) =>
      Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from(plaintext, 'utf8')]),
    decryptString: (ciphertext) => ciphertext.subarray(3).toString('utf8'),
    describeProtectionGap: () => (available ? null : 'no OS keyring'),
    describeSealing: () => sealing
  })
}

describe('saveOpenAiSpeechApiKey OS-backed requirement', () => {
  beforeEach(() => {
    homeState.dir = mkdtempSync(join(tmpdir(), 'orca-speech-key-'))
  })

  afterEach(async () => {
    _resetRequireOsBackedCredentialProtectionForTests()
    _resetSecretStoreForTests()
    vi.restoreAllMocks()
    await clearOpenAiSpeechApiKey().catch(() => {})
    rmSync(homeState.dir, { recursive: true, force: true })
  })

  it('saves sealed when required and OS-keychain sealing is active', async () => {
    installStore(true, { kind: 'os-keychain' })
    setRequireOsBackedCredentialProtectionResolver(() => true)
    await saveOpenAiSpeechApiKey('fixture-key-speech-sealed-001')
    expect(await getOpenAiSpeechApiKeyProtection()).toBe('sealed')
  })

  it('refuses before writing when required but sealing is unavailable or host-key', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    setRequireOsBackedCredentialProtectionResolver(() => true)

    installStore(false, { kind: 'none', reason: 'no OS keyring' })
    await expect(saveOpenAiSpeechApiKey('fixture-key-speech-new-001')).rejects.toThrow(
      'OS-backed protection is required'
    )
    expect(existsSync(getOpenAiKeyPath())).toBe(false)

    installStore(true, { kind: 'host-key', warning: 'host-held key' })
    await expect(saveOpenAiSpeechApiKey('fixture-key-speech-new-001')).rejects.toThrow('host-key')
    expect(existsSync(getOpenAiKeyPath())).toBe(false)
    warnSpy.mockRestore()
  })

  it('leaves an existing key intact on refusal and keeps plaintext fallback when not required', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    installStore(true, { kind: 'os-keychain' })
    await saveOpenAiSpeechApiKey('fixture-key-speech-existing-001')
    const before = readFileSync(getOpenAiKeyPath())

    installStore(false, { kind: 'none', reason: 'no OS keyring' })
    setRequireOsBackedCredentialProtectionResolver(() => true)
    await expect(saveOpenAiSpeechApiKey('fixture-key-speech-replacement-002')).rejects.toThrow(
      'OS-backed protection is required'
    )
    const afterRefusal = readFileSync(getOpenAiKeyPath())
    expect(afterRefusal.length).toBe(before.length)
    expect(afterRefusal.equals(before)).toBe(true)

    setRequireOsBackedCredentialProtectionResolver(() => false)
    await saveOpenAiSpeechApiKey('fixture-key-speech-plain-001')
    expect(await getOpenAiSpeechApiKeyProtection()).toBe('plaintext')
    warnSpy.mockRestore()
  })
})
