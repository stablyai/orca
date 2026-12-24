import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import {
  _resetSecretStoreForTests,
  setSecretStore,
  type SecretStore
} from '../../shared/secure-storage/secret-store'

vi.mock('electron', () => ({
  app: {
    getPath: () => tmpdir(),
    commandLine: { hasSwitch: () => false }
  },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(value, 'utf8'),
    decryptString: (cipher: Buffer) => cipher.toString('utf8'),
    getSelectedStorageBackend: () => 'gnome_libsecret'
  }
}))

import {
  DesktopBackendSecretStore,
  registerBackendOsBackedCredentialRequirement
} from './desktop-backend-secret-store'
import { writeEncryptedCredential } from '../credentials/integration-credential-file'
import type { Store } from '../persistence/loading-store/store'

function fakeStore(required: () => boolean): Store {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial Store fake; only getSettings is read when registering the resolver
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial GlobalSettings fake; only requireOsBackedCredentialProtection is read
    getSettings: () => ({ requireOsBackedCredentialProtection: required() }) as GlobalSettings
  } as Store
}

function untrustedBackendStore(): SecretStore {
  return new DesktopBackendSecretStore(
    async () => {
      throw new Error('control must not be called for a refused save')
    },
    {
      encryptionAvailable: false,
      electronSyncAvailable: false,
      protectionGap: 'no OS keyring',
      sealing: { kind: 'none', reason: 'no OS keyring' },
      mockKeychain: false
    }
  )
}

describe('backend OS-backed credential requirement registration', () => {
  let dir: string
  let unregister: (() => void) | undefined

  afterEach(() => {
    unregister?.()
    unregister = undefined
    _resetSecretStoreForTests()
    rmSync(dir, { recursive: true, force: true })
  })

  it('registers the live resolver so Jira and Linear saves refuse before writing while on and untrusted', async () => {
    dir = mkdtempSync(join(tmpdir(), 'orca-backend-cred-'))
    let required = true
    unregister = registerBackendOsBackedCredentialRequirement(fakeStore(() => required))
    setSecretStore(untrustedBackendStore())

    const jiraPath = join(dir, 'jira.enc')
    const linearPath = join(dir, 'linear.enc')
    await expect(writeEncryptedCredential('Jira', jiraPath, 'jira-fixture-token')).rejects.toThrow(
      'OS-backed protection is required'
    )
    await expect(
      writeEncryptedCredential('Linear', linearPath, 'linear-fixture-token')
    ).rejects.toThrow('OS-backed protection is required')
    expect(existsSync(jiraPath)).toBe(false)
    expect(existsSync(linearPath)).toBe(false)

    required = false
    await writeEncryptedCredential('Jira', jiraPath, 'jira-fixture-token')
    expect(existsSync(jiraPath)).toBe(true)
  })
})
