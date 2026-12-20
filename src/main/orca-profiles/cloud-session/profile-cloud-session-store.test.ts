import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  _resetRequireOsBackedCredentialProtectionForTests,
  setRequireOsBackedCredentialProtectionResolver
} from '../../../shared/secure-storage/credential-protection-requirement'
import {
  _resetSecretStoreForTests,
  setSecretStore,
  type SecretStore
} from '../../../shared/secure-storage/secret-store'
import {
  getOrcaCloudSessionPath,
  readStoredTeamPolicySession,
  saveOrcaCloudSession,
  type OrcaCloudSession
} from './profile-cloud-session-store'

const session: OrcaCloudSession = {
  accessToken: 'access-fixture-001',
  refreshToken: 'refresh-fixture-001',
  expiresAt: 4_000_000_000_000,
  organizations: [],
  capabilities: { flags: {}, refreshedAt: 1 },
  identity: { userId: 'user-1', cloudProfileId: 'cp-1' }
}

function installStore(
  isAvailable: () => boolean,
  encryptString: SecretStore['encryptString']
): void {
  setSecretStore({
    isEncryptionAvailable: isAvailable,
    encryptString,
    decryptString: (cipher) => cipher.toString().slice('sealed:'.length),
    describeProtectionGap: () => (isAvailable() ? null : 'no OS keyring'),
    describeSealing: () =>
      isAvailable() ? { kind: 'os-keychain' } : { kind: 'none', reason: 'no OS keyring' }
  })
}

describe('saveOrcaCloudSession OS-backed requirement', () => {
  let userDataPath: string
  const previousAllowPlaintext = process.env.ORCA_CLOUD_ALLOW_PLAINTEXT_SESSION

  beforeEach(() => {
    userDataPath = mkdtempSync(join(tmpdir(), 'orca-cloud-session-'))
    process.env.ORCA_CLOUD_ALLOW_PLAINTEXT_SESSION = '1'
  })

  afterEach(() => {
    _resetRequireOsBackedCredentialProtectionForTests()
    _resetSecretStoreForTests()
    vi.restoreAllMocks()
    if (previousAllowPlaintext === undefined) {
      delete process.env.ORCA_CLOUD_ALLOW_PLAINTEXT_SESSION
    } else {
      process.env.ORCA_CLOUD_ALLOW_PLAINTEXT_SESSION = previousAllowPlaintext
    }
    rmSync(userDataPath, { recursive: true, force: true })
  })

  it('never falls back to the dev plaintext branch when the probe flips available-then-unavailable', () => {
    let probes = 0
    setSecretStore({
      isEncryptionAvailable: () => {
        probes += 1
        return probes === 1
      },
      encryptString: () => {
        throw new Error('keyring went away mid-save')
      },
      decryptString: (cipher) => cipher.toString(),
      describeProtectionGap: () => null,
      describeSealing: () => ({ kind: 'os-keychain' })
    })
    setRequireOsBackedCredentialProtectionResolver(() => true)

    expect(() => saveOrcaCloudSession('profile-1', userDataPath, session)).toThrow(
      'keyring went away'
    )
    const path = getOrcaCloudSessionPath('profile-1', userDataPath)
    expect(existsSync(path)).toBe(false)
  })

  it('refuses before writing when the probe starts unavailable even if it flips available later', () => {
    let available = false
    installStore(
      () => available,
      (value) => Buffer.from(`sealed:${value}`, 'utf8')
    )
    setRequireOsBackedCredentialProtectionResolver(() => true)

    expect(() => saveOrcaCloudSession('profile-1', userDataPath, session)).toThrow(
      'OS-backed protection is required'
    )
    const path = getOrcaCloudSessionPath('profile-1', userDataPath)
    expect(existsSync(path)).toBe(false)

    available = true
    expect(saveOrcaCloudSession('profile-1', userDataPath, session)).toBe('encrypted')
    expect(readFileSync(path, 'utf8')).not.toContain('dev-plaintext')
  })

  it('refuses requireSealed saves from the captured decision without a second-probe override into dev plaintext', () => {
    let probes = 0
    setSecretStore({
      isEncryptionAvailable: () => {
        probes += 1
        return probes > 1
      },
      encryptString: (value) => Buffer.from(`sealed:${value}`, 'utf8'),
      decryptString: (cipher) => cipher.toString(),
      describeProtectionGap: () => 'no OS keyring',
      describeSealing: () => ({ kind: 'none', reason: 'no OS keyring' })
    })

    expect(() =>
      saveOrcaCloudSession('profile-1', userDataPath, session, { requireSealed: true })
    ).toThrow('no OS keyring')
    expect(existsSync(getOrcaCloudSessionPath('profile-1', userDataPath))).toBe(false)
  })

  it('updates the policy snapshot on memory-only saves so superseded denials do not resurrect', async () => {
    delete process.env.ORCA_CLOUD_ALLOW_PLAINTEXT_SESSION
    installStore(
      () => false,
      (value) => Buffer.from(`sealed:${value}`, 'utf8')
    )
    const governing: OrcaCloudSession = {
      ...session,
      capabilities: {
        flags: { team_settings: true, 'desktop.browserUse': false },
        teamPolicy: { orgIds: ['org-1'] },
        refreshedAt: 1
      }
    }
    setRequireOsBackedCredentialProtectionResolver(() => true)
    expect(
      saveOrcaCloudSession('profile-1', userDataPath, governing, { spentOnFailure: true })
    ).toBe('memory-only')
    await expect(readStoredTeamPolicySession('profile-1', userDataPath)).resolves.toMatchObject({
      capabilities: { flags: { 'desktop.browserUse': false } }
    })

    // Requirement off + still unavailable: the save succeeds memory-only with
    // non-governing capabilities, so the obsolete denial snapshot must go.
    setRequireOsBackedCredentialProtectionResolver(() => false)
    expect(saveOrcaCloudSession('profile-1', userDataPath, session)).toBe('memory-only')
    await expect(readStoredTeamPolicySession('profile-1', userDataPath)).resolves.toBeUndefined()
  })

  it('keeps the dev plaintext branch when the requirement is off', () => {
    installStore(
      () => false,
      (value) => Buffer.from(`sealed:${value}`, 'utf8')
    )
    expect(saveOrcaCloudSession('profile-1', userDataPath, session)).toBe('dev-plaintext')
  })
})
