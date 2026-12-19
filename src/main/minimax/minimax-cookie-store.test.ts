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
  clearMiniMaxSessionCookie,
  getMiniMaxCookiePath,
  getMiniMaxSessionCookieProtection,
  saveMiniMaxSessionCookie
} from './minimax-cookie-store'

function installStore(available: boolean, sealing: SecretSealing): void {
  setSecretStore({
    isEncryptionAvailable: () => available,
    encryptString: (plaintext) => Buffer.from(`sealed:${plaintext}`, 'utf8'),
    decryptString: (ciphertext) => ciphertext.toString('utf8').slice('sealed:'.length),
    describeProtectionGap: () => (available ? null : 'no OS keyring'),
    describeSealing: () => sealing
  })
}

describe('saveMiniMaxSessionCookie OS-backed requirement', () => {
  beforeEach(() => {
    homeState.dir = mkdtempSync(join(tmpdir(), 'orca-minimax-cookie-'))
  })

  afterEach(async () => {
    _resetRequireOsBackedCredentialProtectionForTests()
    _resetSecretStoreForTests()
    vi.restoreAllMocks()
    await clearMiniMaxSessionCookie().catch(() => {})
    rmSync(homeState.dir, { recursive: true, force: true })
  })

  it('saves sealed when required and OS-keychain sealing is active', async () => {
    installStore(true, { kind: 'os-keychain' })
    setRequireOsBackedCredentialProtectionResolver(() => true)
    await saveMiniMaxSessionCookie('session=sealed-001')
    expect(await getMiniMaxSessionCookieProtection()).toBe('sealed')
  })

  it('refuses before writing when required but sealing is unavailable, leaving an existing cookie intact; plaintext fallback stays when not required', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    installStore(true, { kind: 'os-keychain' })
    await saveMiniMaxSessionCookie('session=existing-001')
    const before = readFileSync(getMiniMaxCookiePath(), 'utf8')

    installStore(false, { kind: 'none', reason: 'no OS keyring' })
    setRequireOsBackedCredentialProtectionResolver(() => true)
    await expect(saveMiniMaxSessionCookie('session=new-002')).rejects.toThrow(
      'OS-backed protection is required'
    )
    expect(readFileSync(getMiniMaxCookiePath(), 'utf8')).toBe(before)
    expect(existsSync(getMiniMaxCookiePath())).toBe(true)

    setRequireOsBackedCredentialProtectionResolver(() => false)
    await saveMiniMaxSessionCookie('session=plain-001')
    expect(await getMiniMaxSessionCookieProtection()).toBe('plaintext')
    warnSpy.mockRestore()
  })
})
