import {
  closeTestStores,
  createStore,
  readPersistedState,
  testState,
  writeDataFile
} from '../persistence-test-harness'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { rmSync, mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { getDefaultPersistedState } from '../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { CredentialProtectionRefusedError } from '../../../shared/secure-storage/credential-protection-requirement'
import {
  _resetSecretStoreForTests,
  getSecretStore,
  hasSecretStore,
  setSecretStore
} from '../../../shared/secure-storage/secret-store'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plaintext: string) => Buffer.from(plaintext, 'utf-8'),
    decryptString: (ciphertext: Buffer) => ciphertext.toString('utf-8')
  }
}))

vi.mock('../../telemetry/client', () => ({ track: vi.fn() }))

function writeProfileSettings(settings: Record<string, unknown>): void {
  const defaults = getDefaultPersistedState(testState.dir)
  const { requireOsBackedCredentialProtection: _setting, ...rest } = defaults.settings
  writeDataFile({ ...defaults, settings: { ...rest, ...settings } })
}

function malformedUpdate(value: unknown): Partial<GlobalSettings> {
  return { requireOsBackedCredentialProtection: value } as Partial<GlobalSettings>
}

describe('requireOsBackedCredentialProtection settings sanitization', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-require-os-backed-'))
  })

  afterEach(async () => {
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  it('applies legitimate boolean updates in both directions', async () => {
    const store = await createStore()
    expect(store.getSettings().requireOsBackedCredentialProtection).toBe(false)

    store.updateSettings({ requireOsBackedCredentialProtection: true })
    expect(store.getSettings().requireOsBackedCredentialProtection).toBe(true)

    store.updateSettings({ requireOsBackedCredentialProtection: false })
    expect(store.getSettings().requireOsBackedCredentialProtection).toBe(false)
  })

  it('refuses a new OpenCode session cookie under the requirement without trusted sealing', async () => {
    const store = await createStore()
    store.updateSettings({ requireOsBackedCredentialProtection: true })
    const previous = hasSecretStore() ? getSecretStore() : null
    const sealingStore = (kind: 'host-key' | 'os-keychain') => ({
      isEncryptionAvailable: () => true,
      describeSealing: () =>
        kind === 'host-key' ? ({ kind, warning: 'host-held key' } as const) : ({ kind } as const),
      describeProtectionGap: () => null,
      encryptString: (plaintext: string) => Buffer.from(plaintext, 'utf-8'),
      decryptString: (ciphertext: Buffer) => ciphertext.toString('utf-8')
    })
    try {
      setSecretStore(sealingStore('host-key'))
      expect(() => store.updateSettings({ opencodeSessionCookie: 'synthetic-cookie' })).toThrow(
        CredentialProtectionRefusedError
      )
      expect(store.getSettings().opencodeSessionCookie).toBe('')
      // Clearing a cookie is not a save and stays allowed.
      store.updateSettings({ opencodeSessionCookie: '' })

      setSecretStore(sealingStore('os-keychain'))
      store.updateSettings({ opencodeSessionCookie: 'synthetic-cookie' })
      expect(store.getSettings().opencodeSessionCookie).toBe('synthetic-cookie')
    } finally {
      if (previous) {
        setSecretStore(previous)
      } else {
        _resetSecretStoreForTests()
      }
    }
  })

  it('surfaces a cookie replacement the flush could not seal instead of reporting durability', async () => {
    const store = await createStore()
    const previous = hasSecretStore() ? getSecretStore() : null
    try {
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
      await expect(
        store.updateSettingsAndFlush({ opencodeSessionCookie: 'synthetic-cookie' })
      ).rejects.toThrow('could not be saved because secret storage is unavailable')
    } finally {
      if (previous) {
        setSecretStore(previous)
      } else {
        _resetSecretStoreForTests()
      }
    }
  })

  it('never lets malformed input silently disable an effective requirement', async () => {
    const store = await createStore()
    store.updateSettings({ requireOsBackedCredentialProtection: true })
    await store.flushPendingOrThrowAsync()

    for (const malformed of ['yes', 'true', 1, 0, null, {}, []]) {
      store.updateSettings(malformedUpdate(malformed))
      expect(
        store.getSettings().requireOsBackedCredentialProtection,
        `malformed ${JSON.stringify(malformed)}`
      ).toBe(true)
    }

    await store.flushPendingOrThrowAsync()
    expect(readPersistedState().settings.requireOsBackedCredentialProtection).toBe(true)
  })

  it('never lets malformed input silently enable the requirement either', async () => {
    const store = await createStore()
    store.updateSettings(malformedUpdate('yes'))
    expect(store.getSettings().requireOsBackedCredentialProtection).toBe(false)
  })

  it('loads a saved true explicitly and any malformed saved value as false', async () => {
    writeProfileSettings({ requireOsBackedCredentialProtection: true })
    const enabled = await createStore()
    expect(enabled.getSettings().requireOsBackedCredentialProtection).toBe(true)
    await closeTestStores()

    writeProfileSettings({ requireOsBackedCredentialProtection: 'yes' })
    const malformed = await createStore()
    expect(malformed.getSettings().requireOsBackedCredentialProtection).toBe(false)
  })
})
